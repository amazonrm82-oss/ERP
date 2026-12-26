import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { asAdmin, asMfaUser, asService, asUser, closePool, createOrg, createUser, insertLead } from "./helpers";

afterAll(closePool);

// the owner fills app.settings 'consent_hash_key' per environment; the tests use their own
const setKey = () =>
  asAdmin((q) => q("insert into app.settings (key, value) values ('consent_hash_key', 'test-consent-key') on conflict (key) do update set value = excluded.value"));

type Claimed = { id: string; lease: string };

const enqueue = (org: string, payload: Record<string, unknown>) =>
  asAdmin(async (q) => (await q<{ id: string }>("select app.enqueue_job($1, 'message.send', $2, null) as id", [org, JSON.stringify({ message_type: "collection", ...payload })])).rows[0].id);
const claim = () => asService(async (q) => (await q<{ r: Claimed[] }>("select public.claim_jobs($1, $2) as r", [["message.send"], 20])).rows[0].r);
const anyHour = (org: string) =>
  asAdmin(async (q) => {
    await q(
      `insert into public.org_message_settings (organization_id, window_from, window_until, skip_rest_days) values ($1, '00:00', '24:00', false)
       on conflict (organization_id) do update set window_from = excluded.window_from, window_until = excluded.window_until, skip_rest_days = false`,
      [org],
    );
    await q("update app.message_send_rate set sent = 0 where organization_id = $1", [org]);
    await q("update app.message_system_rate set sent = 0");
  });
const maySend = async (org: string, job: Claimed) => {
  await anyHour(org);
  return asService(async (q) => (await q<{ r: Record<string, unknown> }>("select public.job_message_may_send($1, $2) as r", [job.id, job.lease])).rows[0].r);
};
const jobOf = (id: string) => asAdmin(async (q) => (await q<{ status: string; last_error: string | null }>("select status, last_error from app.jobs where id = $1", [id])).rows[0]);
const due = (id: string) => asAdmin((q) => q("update app.jobs set next_run_at = now() - interval '1 second' where id = $1", [id]));

/**
 * CNS-11 review: the platform's hold and public.job_message_may_send itself. A job waits while held, is cancelled once the
 * hold lasted more than 24 hours (also after the release), is never cancelled by an old long business pause after a short
 * hold, and a new hold starts its own clock.
 */
describe("the platform's sending hold in the send check (CNS-11)", () => {
  let owner: { id: string };
  let platformOwner: { id: string };
  let org: string;
  let lead: string;
  const hold = (held: boolean) => asMfaUser(platformOwner.id, (q) => q("select public.platform_set_sending_hold($1, $2, 'שיעור הסרות חריג')", [org, held]));
  const backdateHold = (by: string) => asAdmin((q) => q("update app.platform_sending_holds set held_at = now() - $2::interval where organization_id = $1", [org, by]));

  beforeAll(async () => {
    await setKey();
    owner = await createUser("hold-queue-owner");
    org = await createOrg(owner.id, "עסק מושעה");
    platformOwner = await createUser("hold-queue-platform");
    await asAdmin((q) => q("insert into app.platform_staff (user_id, role) values ($1, 'owner') on conflict (user_id) do update set role = 'owner'", [platformOwner.id]));
    lead = await insertLead(owner.id, org, { email: "hold@example.test" });
  });
  // every test starts from an empty queue and no hold
  beforeEach(async () => {
    await asAdmin(async (q) => {
      await q("update app.jobs set status = 'done', lease_id = null, locked_until = null where status in ('queued', 'failed', 'running')");
      await q("update app.platform_sending_holds set held = false where organization_id = $1", [org]);
    });
  });
  afterAll(async () => {
    await asAdmin(async (q) => {
      await q("delete from app.platform_staff where user_id = $1", [platformOwner.id]);
      await q("delete from app.platform_sending_holds where organization_id = $1", [org]);
    });
  });

  it("waits while held, and is sent after a short hold is released", async () => {
    await hold(true);
    const id = await enqueue(org, { channel: "email", lead_id: lead });
    const [job] = await claim();
    expect(await maySend(org, job)).toEqual({ may_send: false, reason: "sending_paused", retry: true });
    expect(await jobOf(id)).toMatchObject({ status: "queued", last_error: "waiting:sending_paused" });
    await hold(false);
    await due(id);
    const [again] = await claim();
    expect(await maySend(org, again)).toEqual({ may_send: true });
  });

  it("is cancelled once the hold lasted more than 24 hours, while held and after the release", async () => {
    await hold(true);
    const id = await enqueue(org, { channel: "email", lead_id: lead });
    const [job] = await claim();
    expect(await maySend(org, job)).toMatchObject({ reason: "sending_paused" });
    await backdateHold("25 hours");
    await due(id);
    const [late] = await claim();
    expect(await maySend(org, late)).toEqual({ may_send: false, reason: "pause_expired" });
    expect(await jobOf(id)).toMatchObject({ status: "refused", last_error: "refused:pause_expired" });

    // a job that waited through a long hold and comes due only after the release is cancelled too
    const waited = await enqueue(org, { channel: "email", lead_id: lead });
    await asAdmin((q) => q("update app.jobs set last_error = 'waiting:sending_paused' where id = $1", [waited]));
    await hold(false);
    const [after] = await claim();
    expect(after.id).toBe(waited);
    expect(await maySend(org, after)).toEqual({ may_send: false, reason: "pause_expired" });
    // a job made after the release is sent
    const fresh = await enqueue(org, { channel: "email", lead_id: lead });
    const [f] = await claim();
    expect(f.id).toBe(fresh);
    expect(await maySend(org, f)).toEqual({ may_send: true });
  });

  it("a job that waited during a short hold is not cancelled by an old long pause of the business", async () => {
    await asUser(owner.id, (q) =>
      q("insert into public.org_sending_pauses (organization_id, paused, reason) values ($1, true, 'אבל') on conflict (organization_id) do update set paused = true, reason = 'אבל'", [org]),
    );
    await asUser(owner.id, (q) => q("update public.org_sending_pauses set paused = false, reason = null where organization_id = $1", [org]));
    // the business's pause lasted 3 days and ended 2 days ago
    await asAdmin((q) => q("update public.org_sending_pauses set paused_at = now() - interval '5 days', resumed_at = now() - interval '2 days' where organization_id = $1", [org]));
    await hold(true);
    const id = await enqueue(org, { channel: "email", lead_id: lead });
    const [job] = await claim();
    expect(await maySend(org, job)).toMatchObject({ reason: "sending_paused" });
    await hold(false);
    await due(id);
    const [again] = await claim();
    expect(await maySend(org, again)).toEqual({ may_send: true });
  });

  it("a new hold starts its own clock: an earlier long hold does not cancel a fresh one", async () => {
    await hold(true);
    await backdateHold("3 days");
    await hold(false);
    const released = await asAdmin(async (q) => (await q<{ r: string | null }>("select released_at as r from app.platform_sending_holds where organization_id = $1", [org])).rows[0].r);
    expect(released).not.toBeNull();
    await hold(true);
    const state = await asAdmin(
      async (q) =>
        (await q<{ age: number; released: string | null }>("select extract(epoch from now() - held_at)::int as age, released_at as released from app.platform_sending_holds where organization_id = $1", [org])).rows[0],
    );
    expect(state.age).toBeLessThan(60);
    expect(state.released).toBeNull();
    const id = await enqueue(org, { channel: "email", lead_id: lead });
    const [job] = await claim();
    expect(await maySend(org, job)).toEqual({ may_send: false, reason: "sending_paused", retry: true });
    expect(await jobOf(id)).toMatchObject({ status: "queued" });
  });
});

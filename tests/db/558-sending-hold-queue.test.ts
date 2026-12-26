import { randomUUID } from "node:crypto";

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
  const backdateBusinessPause = (pausedAgo: string, resumedAgo: string) =>
    asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.org_sending_pauses set paused_at = now() - $2::interval, resumed_at = now() - $3::interval where organization_id = $1", [org, pausedAgo, resumedAgo]);
    });
  const setJob = (id: string, createdAgo: string, runAgo: string) =>
    asAdmin((q) => q("update app.jobs set created_at = now() - $2::interval, next_run_at = now() - $3::interval where id = $1", [id, createdAgo, runAgo]));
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
    // the business's pause lasted 3 days and ended 2 days ago (the stamps are server-kept: triggers off for this write)
    await backdateBusinessPause("5 days", "2 days");
    await hold(true);
    const id = await enqueue(org, { channel: "email", lead_id: lead });
    const [job] = await claim();
    expect(await maySend(org, job)).toMatchObject({ reason: "sending_paused" });
    await hold(false);
    await due(id);
    const [again] = await claim();
    expect(await maySend(org, again)).toEqual({ may_send: true });
  });

  it("021784: a job made during a long business pause for after it, then marked by a short platform hold, is not cancelled", async () => {
    await asUser(owner.id, (q) =>
      q("insert into public.org_sending_pauses (organization_id, paused, reason) values ($1, true, 'אבל') on conflict (organization_id) do update set paused = true, reason = 'אבל'", [org]),
    );
    const id = await enqueue(org, { channel: "email", lead_id: lead });
    await asUser(owner.id, (q) => q("update public.org_sending_pauses set paused = false, reason = null where organization_id = $1", [org]));
    // the pause lasted 28 hours and ended 2 hours ago; the job was made during it for an hour after the resume
    await backdateBusinessPause("30 hours", "2 hours");
    await setJob(id, "29 hours", "1 hour");
    // a short platform hold marks it waiting, then is released
    await hold(true);
    const [job] = await claim();
    expect(job.id).toBe(id);
    expect(await maySend(org, job)).toMatchObject({ reason: "sending_paused" });
    expect(await jobOf(id)).toMatchObject({ last_error: "waiting:sending_paused" });
    await hold(false);
    await due(id);
    const [again] = await claim();
    expect(await maySend(org, again)).toEqual({ may_send: true });
  });

  it("021784 mirror: a job made during a long platform hold for after it, then marked by a short business pause, is not cancelled", async () => {
    await hold(true);
    const id = await enqueue(org, { channel: "email", lead_id: lead });
    await hold(false);
    // the hold lasted 28 hours and was released 2 hours ago; the job was made during it for an hour after the release
    await asAdmin((q) => q("update app.platform_sending_holds set held_at = now() - interval '30 hours', released_at = now() - interval '2 hours' where organization_id = $1", [org]));
    await setJob(id, "29 hours", "1 hour");
    // a short pause of the business marks it waiting, then is resumed
    await asUser(owner.id, (q) =>
      q("insert into public.org_sending_pauses (organization_id, paused, reason) values ($1, true, 'קצר') on conflict (organization_id) do update set paused = true, reason = 'קצר'", [org]),
    );
    const [job] = await claim();
    expect(job.id).toBe(id);
    expect(await maySend(org, job)).toMatchObject({ reason: "sending_paused" });
    await asUser(owner.id, (q) => q("update public.org_sending_pauses set paused = false, reason = null where organization_id = $1", [org]));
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
  // 021785: a job that waited through a long episode is judged by its first due time (app.jobs.pause_due_at), so a later
  // short episode of the other kind that marks it again and moves it on never frees it
  const business = (paused: boolean, reason = "קצר") =>
    paused
      ? asUser(owner.id, (q) =>
          q("insert into public.org_sending_pauses (organization_id, paused, reason) values ($1, true, $2) on conflict (organization_id) do update set paused = true, reason = $2", [org, reason]),
        )
      : asUser(owner.id, (q) => q("update public.org_sending_pauses set paused = false, reason = null where organization_id = $1", [org]));
  const longHoldEnded = () =>
    asAdmin((q) => q("update app.platform_sending_holds set held = false, held_at = now() - interval '30 hours', released_at = now() - interval '2 hours' where organization_id = $1", [org]));
  const backlog = async (marked: boolean) => {
    const id = await enqueue(org, { channel: "email", lead_id: lead });
    // made 29 hours ago, due 28 hours ago (inside the long episode that ended 2 hours ago); a marked one was held then
    await asAdmin((q) =>
      q(
        `update app.jobs set created_at = now() - interval '29 hours', next_run_at = now() - interval '28 hours',
                pause_due_at = case when $2 then now() - interval '28 hours' end,
                last_error = case when $2 then 'waiting:sending_paused' end
          where id = $1`,
        [id, marked],
      ),
    );
    return id;
  };
  const movePause = () =>
    asAdmin((q) => q("select app.message_move_waiting($1, $2, now() + interval '5 minutes', 'sending_paused', null, 'pause')", [org, randomUUID()]));
  const jobRow = (id: string) =>
    asAdmin(
      async (q) =>
        (await q<{ last_error: string | null; pause_due_old: boolean; next_later: boolean }>(
          `select last_error, pause_due_at < now() - interval '27 hours' as pause_due_old, next_run_at > now() as next_later
             from app.jobs where id = $1`,
          [id],
        )).rows[0],
    );

  for (const marked of [true, false]) {
    it(`021785: a backlog job (${marked ? "marked" : "never checked"}) of a long business pause, re-marked by a short platform hold, is still cancelled`, async () => {
      await business(true, "אבל");
      await business(false);
      await backdateBusinessPause("30 hours", "2 hours");
      const id = await backlog(marked);
      // a short platform hold re-marks it through the batch move (another job's check) and moves it past end + 5 minutes
      await hold(true);
      await movePause();
      expect(await jobRow(id)).toEqual({ last_error: "waiting:sending_paused", pause_due_old: true, next_later: true });
      await hold(false);
      await due(id);
      const [again] = await claim();
      expect(again.id).toBe(id);
      expect(await maySend(org, again)).toEqual({ may_send: false, reason: "pause_expired" });
      expect(await jobOf(id)).toMatchObject({ status: "refused", last_error: "refused:pause_expired" });
    });

    it(`021785 mirror: a backlog job (${marked ? "marked" : "never checked"}) of a long platform hold, re-marked by a short business pause, is still cancelled`, async () => {
      await business(false);
      await longHoldEnded();
      const id = await backlog(marked);
      await business(true);
      await movePause();
      expect(await jobRow(id)).toEqual({ last_error: "waiting:sending_paused", pause_due_old: true, next_later: true });
      await business(false);
      await due(id);
      const [again] = await claim();
      expect(again.id).toBe(id);
      expect(await maySend(org, again)).toEqual({ may_send: false, reason: "pause_expired" });
    });
  }

  it("021785: while the short episode still holds, a job that waited through the long one is cancelled at once", async () => {
    await business(false);
    await longHoldEnded();
    const id = await backlog(false);
    await business(true);
    const [job] = await claim();
    expect(job.id).toBe(id);
    expect(await maySend(org, job)).toEqual({ may_send: false, reason: "pause_expired" });
    await business(false);
  });

  it("021785: a job marked in the last 5 minutes of a pause just over 24 hours is cancelled", async () => {
    await business(true, "אבל");
    await business(false);
    // the pause lasted 24 hours and 10 minutes and ended 50 minutes ago
    await backdateBusinessPause("25 hours", "50 minutes");
    const id = await enqueue(org, { channel: "email", lead_id: lead });
    // made before the pause, first held 3 minutes before its end and moved 5 minutes on (past the end)
    await asAdmin((q) =>
      q(
        `update app.jobs set created_at = now() - interval '26 hours', pause_due_at = now() - interval '53 minutes',
                next_run_at = now() - interval '48 minutes', last_error = 'waiting:sending_paused'
          where id = $1`,
        [id],
      ),
    );
    const [job] = await claim();
    expect(job.id).toBe(id);
    expect(await maySend(org, job)).toEqual({ may_send: false, reason: "pause_expired" });
  });

  it("021785: an hours, rate or cap move after a long platform hold never frees a job that waited through it", async () => {
    // the business's own latest pause is a short one (it covers nothing)
    await business(true);
    await business(false);
    await longHoldEnded();
    const mark = await asAdmin(async (q) => {
      const ids: string[] = [];
      for (const marked of [true, false]) {
        const id = (await q<{ id: string }>("select app.enqueue_job($1, 'message.send', $2, null) as id", [org, JSON.stringify({ message_type: "marketing", channel: "email", lead_id: lead })])).rows[0].id;
        await q(
          `update app.jobs set created_at = now() - interval '29 hours', next_run_at = now() - interval '28 hours',
                  pause_due_at = case when $2 then now() - interval '28 hours' end,
                  last_error = case when $2 then 'waiting:sending_paused' end
            where id = $1`,
          [id, marked],
        );
        ids.push(id);
      }
      return ids;
    });
    // a job made after the release is moved, so the calls work
    const control = await asAdmin(async (q) => (await q<{ id: string }>("select app.enqueue_job($1, 'message.send', $2, null) as id", [org, JSON.stringify({ message_type: "marketing", channel: "email", lead_id: lead })])).rows[0].id);
    for (const [kind, mark2, ch] of [["hours", "sending_hours", null], ["rate", "rate", "email"], ["cap", "over_cap", "email"]] as const) {
      await asAdmin((q) => q("update app.jobs set next_run_at = now() - interval '1 second', last_error = null, cap_wait = null where id = $1", [control]));
      const moved = await asAdmin(
        async (q) => (await q<{ n: number }>("select app.message_move_waiting($1, $2, now() + interval '1 hour', $3, $4, $5) as n", [org, randomUUID(), mark2, ch, kind])).rows[0].n,
      );
      expect(moved, kind).toBe(1);
      expect((await jobOf(control)).last_error, kind).toBe(`waiting:${mark2}`);
      for (const id of mark) expect((await jobRow(id)).next_later, kind).toBe(false);
    }
    await asAdmin((q) => q("update app.jobs set status = 'done' where id = $1", [control]));
    const jobs = await claim();
    expect(jobs.map((j) => j.id).sort()).toEqual([...mark].sort());
    for (const job of jobs) expect(await maySend(org, job)).toEqual({ may_send: false, reason: "pause_expired" });
  });
});

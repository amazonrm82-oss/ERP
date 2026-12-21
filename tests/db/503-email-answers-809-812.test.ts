import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser, insertLead, pgError } from "./helpers";

// Owner's answers of 21 December 2026 (migrations _email_tracking_plan.sql and _email_bcc_attachment_lines.sql):
// (810) ב open counts from the basic plan up (plan key `email_tracking`); (809) א opens only (nothing changes for clicks);
// (811) א a BCC email's files stay on the first entry, the other entries name it; (812) ב a BCC entry counts what was not kept.

const KEY = "test-consent-key";
const SITE = "https://mexuz.test";

type Claimed = { id: string; lease: string };
type Answer = Record<string, unknown>;
type Upload = { index: number; id: string; path: string };

afterAll(closePool);

const prepared = async (org: string, payload: Answer): Promise<Claimed> => {
  const id = await asAdmin(async (q) => (await q<{ id: string }>("select app.enqueue_job($1, 'message.send', $2::jsonb, null) as id", [org, JSON.stringify(payload)])).rows[0].id);
  const rows = await asService(async (q) => (await q<{ r: Claimed[] }>("select public.claim_jobs(array['message.send'], 100) as r")).rows[0].r);
  const job = rows.find((r) => r.id === id);
  expect(job, "claimed").toBeDefined();
  await asAdmin((q) => q("update app.jobs set send_checked_lease = lease_id, usage_counted = true where id = $1", [id]));
  return job as Claimed;
};
const compose = (job: Claimed) =>
  asService(async (q) => (await q<{ r: Answer }>("select public.email_job_compose($1, $2, $3) as r", [job.id, job.lease, SITE])).rows[0].r);
const keyOff = (org: string, off: boolean) =>
  asAdmin((q) =>
    q(
      `update public.subscriptions set feature_overrides = case when $2 then coalesce(feature_overrides, '{}'::jsonb) || '{"email_tracking": false}'
                                                               else coalesce(feature_overrides, '{}'::jsonb) - 'email_tracking' end
        where organization_id = $1`,
      [org, off],
    ),
  );
const upsertSwitch = (on: boolean) =>
  `insert into public.org_message_settings (organization_id, email_tracking) values ($1, ${on}) on conflict (organization_id) do update set email_tracking = excluded.email_tracking`;

describe("owner (810) ב: open counts from the basic plan up", () => {
  let owner: { id: string }, member: { id: string };
  let org: string, lead: string, t: string;

  beforeAll(async () => {
    await asAdmin((q) => q("insert into app.settings (key, value) values ('consent_hash_key', $1) on conflict (key) do update set value = excluded.value", [KEY]));
    owner = await createUser("e810-owner");
    org = await createOrg(owner.id, "עסק המפתח");
    member = await addMember(org, owner.id, "member", "e810-member");
    lead = await insertLead(member.id, org, { full_name: "דנה כהן", email: "dana-810@example.test", owner_id: member.id });
    t = await asAdmin(
      async (q) =>
        (
          await q<{ id: string }>(
            `insert into public.message_templates (organization_id, name, channel, message_type, subject, body, is_active)
             values ($1, $2, 'email', 'requested_document', 'שלום', 'שלום {שם פרטי}', true) returning id`,
            [org, `t-810-${process.pid}`],
          )
        ).rows[0].id,
    );
  });
  beforeEach(() => asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null where status in ('queued', 'failed', 'running')")));

  it("is its own key: basic, pro and business on, personal and the free plan off; the fallback is off", async () => {
    const plans = await asAdmin(async (q) => (await q<{ key: string; on: boolean | null }>("select key, (features ->> 'email_tracking')::boolean as on from public.plans order by key")).rows);
    const byKey = Object.fromEntries(plans.map((p) => [p.key, p.on]));
    expect(byKey).toMatchObject({ personal: false, basic: true, pro: true, business: true });
    if ("free" in byKey) expect(byKey.free).toBe(false);
    expect(await asAdmin(async (q) => (await q<{ v: boolean }>("select (app.plan_key_defaults() -> 'features' ->> 'email_tracking')::boolean as v")).rows[0].v)).toBe(false);
    const listed = await asUser(owner.id, async (q) => (await q<{ p: Array<{ key: string; features: string[] }> }>("select public.plans_public() as p")).rows[0].p);
    expect(listed.find((p) => p.key === "basic")?.features).toContain("email_tracking");
    expect(listed.find((p) => p.key === "personal")?.features).not.toContain("email_tracking");
  });

  it("switching on needs the key, for owners and for the server; switching off always passes", async () => {
    await keyOff(org, true);
    const refused = await pgError(asUser(owner.id, (q) => q(upsertSwitch(true), [org])));
    expect(refused).toMatchObject({ code: "P0001", hint: "feature:email_tracking" });
    expect(await pgError(asAdmin((q) => q(upsertSwitch(true), [org])))).toMatchObject({ hint: "feature:email_tracking" });
    // off, and every other column, pass without the key
    await asUser(owner.id, (q) => q(upsertSwitch(false), [org]));
    await asUser(owner.id, (q) => q("update public.org_message_settings set skip_rest_days = true where organization_id = $1", [org]));
    // a member is refused by the table's policies first (nothing told about the plan)
    const rows = await asUser(member.id, async (q) => (await q("update public.org_message_settings set email_tracking = true where organization_id = $1 returning 1", [org])).rows.length);
    expect(rows).toBe(0);
    await keyOff(org, false);
    await asUser(owner.id, (q) => q(upsertSwitch(true), [org]));
    expect(await asAdmin(async (q) => (await q<{ e: boolean }>("select email_tracking as e from public.org_message_settings where organization_id = $1", [org])).rows[0].e)).toBe(true);
  });

  it("a business that switched it on before keeps the switch, but nothing is minted or counted without the key", async () => {
    await asAdmin((q) => q(upsertSwitch(true), [org]));
    const before = await compose(await prepared(org, { channel: "email", message_type: "requested_document", template_id: t, lead_id: lead, reply_to_user_id: member.id }));
    const token = String((before.tracking as { open: string }).open).split("/").pop() as string;
    const job = await asAdmin(async (q) => (await q<{ j: string }>("select job_id as j from app.email_tracking_tokens where token_sha256 = encode(sha256(convert_to($1, 'UTF8')), 'hex')", [token])).rows[0].j);
    const track = () => asService(async (q) => (await q<{ r: Answer }>("select public.email_track($1, 'open', null) as r", [token])).rows[0].r);
    expect(await track()).toEqual({ status: "ok" });
    const opens = () => asAdmin(async (q) => (await q<{ n: number | null }>("select opens as n from app.email_tracking_stats where job_id = $1", [job])).rows[0]?.n ?? 0);
    expect(await opens()).toBe(1);

    await keyOff(org, true);
    // the switch stays as it was (no row is rewritten)
    expect(await asAdmin(async (q) => (await q<{ e: boolean }>("select email_tracking as e from public.org_message_settings where organization_id = $1", [org])).rows[0].e)).toBe(true);
    // a new email gets no pixel
    const after = await compose(await prepared(org, { channel: "email", message_type: "requested_document", template_id: t, lead_id: lead, reply_to_user_id: member.id }));
    expect(after.to).toBe("dana-810@example.test");
    expect(after).not.toHaveProperty("tracking");
    // an earlier token still answers its pixel, uncounted
    expect(await track()).toEqual({ status: "ok" });
    expect(await opens()).toBe(1);
    // the key back: counted again
    await keyOff(org, false);
    expect(await track()).toEqual({ status: "ok" });
    expect(await opens()).toBe(2);
  });

  it("only the server reaches the guard; no new grants", async () => {
    const grants = await asAdmin(
      async (q) =>
        (
          await q<{ a: boolean; s: boolean; p: boolean }>(
            `select has_function_privilege('authenticated', 'app.org_message_settings_email_tracking_key()', 'execute') as a,
                    has_function_privilege('service_role', 'app.org_message_settings_email_tracking_key()', 'execute') as s,
                    has_function_privilege('authenticated', 'app.email_attachment_entry_not_stored()', 'execute') as p`,
          )
        ).rows[0],
    );
    expect(grants).toEqual({ a: false, s: false, p: false });
  });
});

describe("owners (811) א and (812) ב: a BCC email's attachments on the timeline", () => {
  let owner: { id: string; email: string };
  let org: string, bcc: string;
  let seq = (process.pid % 100000) * 1000 + 800;
  const mid = () => `<a811-${(seq += 1)}@mail.example>`;
  const inbound = (email: Record<string, unknown>) =>
    asService(async (q) => (await q<{ r: Answer }>("select public.email_inbound('fake', $1, $2, true) as r", [bcc, JSON.stringify(email)])).rows[0].r);
  const record = (id: unknown, outcome: string, code: string | null = null) =>
    asService(async (q) => (await q<{ r: Answer }>("select public.email_attachment_record($1, $2, $3) as r", [id, outcome, code])).rows[0].r);
  const entries = (leads: string[]) =>
    asAdmin(
      async (q) =>
        (await q<{ id: string; lead_id: string; metadata: Answer }>(
          "select id, lead_id, metadata from public.activities where lead_id = any($1) and type = 'email' order by created_at, id",
          [leads],
        )).rows,
    );
  const pdf = (name: string, size = 900) => ({ filename: name, content_type: "application/pdf", size });

  beforeAll(async () => {
    owner = await createUser("e811-owner");
    org = await createOrg(owner.id, "עסק ההעתק");
    bcc = await asUser(owner.id, async (q) => (await q<{ r: { local_part: string } }>("select public.email_bcc_address($1) as r", [org])).rows[0].r.local_part);
  });

  it("keeps the files once, on the first entry; every other entry names it, and nobody is notified", async () => {
    const one = await insertLead(owner.id, org, { email: "e811-one@cust.example" });
    const two = await insertLead(owner.id, org, { email: "e811-two@cust.example" });
    const three = await insertLead(owner.id, org, { email: "e811-three@cust.example" });
    const bells = async () => asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int as n from public.notifications where organization_id = $1", [org])).rows[0].n);
    const bellsBefore = await bells();
    const answer = await inbound({
      id: mid(),
      from: { address: owner.email },
      to: ["e811-one@cust.example", "e811-two@cust.example", "e811-three@cust.example"],
      subject: "מצורף",
      attachments: 3,
      attachment_files: [pdf("good.pdf"), { filename: "virus.exe", content_type: "application/x-msdownload", size: 100 }, pdf("big.pdf", 26214401)],
    });
    expect(answer).toMatchObject({ status: "stored", entries: 3 });
    const rows = await entries([one, two, three]);
    expect(rows).toHaveLength(3);
    const [u] = answer.uploads as Upload[];
    const firstId = await asAdmin(async (q) => (await q<{ a: string }>("select activity_id as a from app.email_attachments where id = $1", [u.id])).rows[0].a);
    const first = rows.find((r) => r.id === firstId)!;
    const others = rows.filter((r) => r.id !== firstId);
    expect(first.metadata).not.toHaveProperty("attachments_on");
    // (812) ב: the first entry counts what was not kept, closed codes only, no file name
    expect(first.metadata.attachments_not_stored).toEqual({ type: 1, size: 1 });
    expect(JSON.stringify(first.metadata)).not.toContain("virus");
    for (const other of others) {
      expect(other.metadata.attachments_on).toEqual({ activity_id: first.id, lead_id: first.lead_id });
      expect(other.metadata).not.toHaveProperty("attachments_not_stored");
    }
    // a later outcome of the kept attachment counts too (the record call: the provider gave nothing)
    expect(await record(u.id, "not_stored", "provider")).toEqual({ status: "not_stored", code: "provider" });
    const again = (await entries([one, two, three])).find((r) => r.id === firstId)!;
    expect(again.metadata.attachments_not_stored).toEqual({ type: 1, size: 1, provider: 1 });
    // the same row ended twice is counted once
    expect(await record(u.id, "not_stored", "size")).toEqual({ status: "finished" });
    expect(((await entries([one, two, three])).find((r) => r.id === firstId)!.metadata.attachments_not_stored as Answer).provider).toBe(1);
    expect(await bells()).toBe(bellsBefore);
  });

  it("an email without attachments names nothing; a single entry has nothing to point at", async () => {
    const a = await insertLead(owner.id, org, { email: "e811-a@cust.example" });
    const b = await insertLead(owner.id, org, { email: "e811-b@cust.example" });
    expect(await inbound({ id: mid(), from: { address: owner.email }, to: ["e811-a@cust.example", "e811-b@cust.example"], subject: "בלי", attachments: 0 })).toMatchObject({ entries: 2 });
    for (const row of await entries([a, b])) {
      expect(row.metadata).not.toHaveProperty("attachments_on");
      expect(row.metadata).not.toHaveProperty("attachments_not_stored");
    }
    const c = await insertLead(owner.id, org, { email: "e811-c@cust.example" });
    await inbound({ id: mid(), from: { address: owner.email }, to: ["e811-c@cust.example"], subject: "אחד", attachments: 1, attachment_files: [pdf("one.pdf")] });
    const [only] = await entries([c]);
    expect(only.metadata).not.toHaveProperty("attachments_on");
  });

  it("the expiry sweep counts on the entry as well", async () => {
    const d = await insertLead(owner.id, org, { email: "e811-d@cust.example" });
    const answer = await inbound({ id: mid(), from: { address: owner.email }, to: ["e811-d@cust.example"], subject: "ישן", attachments: 1, attachment_files: [pdf("late.pdf")] });
    const [u] = answer.uploads as Upload[];
    await asAdmin(async (q) => {
      await q("update app.email_attachments set created_at = now() - interval '1 hour' where id = $1", [u.id]);
      await q("select app.sweep_email_attachments()");
    });
    const [entry] = await entries([d]);
    expect(entry.metadata.attachments_not_stored).toEqual({ expired: 1 });
  });

  it("an intake email keeps counting on the email itself, not on any entry", async () => {
    const local = await asUser(owner.id, async (q) => (await q<{ r: { local_part: string } }>("select public.email_intake_address_set($1, 'on') as r", [org])).rows[0].r.local_part);
    const r = await asService(async (q) =>
      (await q<{ r: Answer }>("select public.email_inbound('fake', $1, $2, true) as r", [
        local,
        JSON.stringify({ id: mid(), from: { address: "e812-intake@cust.example" }, attachments: 1, attachment_files: [{ filename: "x.exe", content_type: "application/x-msdownload", size: 10 }] }),
      ])).rows[0].r,
    );
    expect(r).toEqual({ status: "stored" });
    const kept = await asAdmin(
      async (q) =>
        (await q<{ n: Answer }>(
          "select e.attachments_not_stored as n from public.email_messages e join public.leads l on l.id = e.lead_id where l.email = 'e812-intake@cust.example'",
        )).rows[0].n,
    );
    expect(kept).toEqual({ type: 1 });
  });
});

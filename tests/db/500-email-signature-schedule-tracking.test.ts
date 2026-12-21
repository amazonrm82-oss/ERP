import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser, insertLead, pgError } from "./helpers";

// EML-06: the person's signature (part one), scheduled card emails (part two) and open and click counts (part three)
const KEY = "test-consent-key";
const SITE = "https://mexuz.test";

type Claimed = { id: string; lease: string };
type Answer = Record<string, unknown>;

afterAll(closePool);

const FIXTURE: { in: string | null; out: string | null }[] = JSON.parse(
  readFileSync(fileURLToPath(new URL("../unit/fixtures/email-signatures.json", import.meta.url)), "utf8"),
);

const template = (org: string, fields: { type: string; body: string; subject?: string }) =>
  asAdmin(
    async (q) =>
      (
        await q<{ id: string }>(
          `insert into public.message_templates (organization_id, name, channel, message_type, subject, body, is_active)
           values ($1, $2, 'email', $3, $4, $5, true) returning id`,
          [org, `t-${Math.random().toString(36).slice(2, 10)}`, fields.type, fields.subject ?? "שלום {שם פרטי}", fields.body],
        )
      ).rows[0].id,
  );

/** A message.send job queued, claimed, passed and counted by the send check, as the worker holds it. */
const prepared = async (org: string, payload: Answer): Promise<Claimed> => {
  const id = await asAdmin(async (q) => (await q<{ id: string }>("select app.enqueue_job($1, 'message.send', $2::jsonb, null) as id", [org, JSON.stringify(payload)])).rows[0].id);
  return claim(id);
};
const claim = async (id: string): Promise<Claimed> => {
  const rows = await asService(async (q) => (await q<{ r: Claimed[] }>("select public.claim_jobs(array['message.send'], 100) as r")).rows[0].r);
  const job = rows.find((r) => r.id === id);
  expect(job, "claimed").toBeDefined();
  await asAdmin((q) => q("update app.jobs set send_checked_lease = lease_id, usage_counted = true where id = $1", [id]));
  return job as Claimed;
};
const compose = (job: Claimed, site: string | null = SITE) =>
  asService(async (q) => (await q<{ r: Answer }>("select public.email_job_compose($1, $2, $3) as r", [job.id, job.lease, site])).rows[0].r);

describe("EML-06: the sending person's signature", () => {
  let owner: { id: string }, member: { id: string };
  let org: string;

  beforeAll(async () => {
    await asAdmin((q) => q("insert into app.settings (key, value) values ('consent_hash_key', $1) on conflict (key) do update set value = excluded.value", [KEY]));
    owner = await createUser("esig-owner");
    org = await createOrg(owner.id, "עסק החתימה");
    member = await addMember(org, owner.id, "member", "esig-member");
    await asAdmin(async (q) => {
      await q("update public.organizations set phone = '03-5550000' where id = $1", [org]);
      await q(
        "insert into public.org_document_settings (organization_id, address_line, city) values ($1, 'הרצל 1', 'תל אביב') on conflict (organization_id) do update set address_line = excluded.address_line, city = excluded.city",
        [org],
      );
    });
  });
  beforeEach(() => asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null where status in ('queued', 'failed', 'running')")));

  it("cleans a signature as emailSignatureText does (shared fixture)", async () => {
    for (const row of FIXTURE) {
      const out = await asAdmin(async (q) => (await q<{ s: string | null }>("select app.email_signature_text($1) as s", [row.in])).rows[0].s);
      expect(out, JSON.stringify(row.in)).toBe(row.out);
    }
    expect(await asAdmin(async (q) => (await q<{ n: number }>("select char_length(app.email_signature_text(repeat('א', 600))) as n")).rows[0].n)).toBe(500);
  });

  it("is appended to a person's send, after the text, never filled, and the length rule judges it", async () => {
    await asUser(member.id, (q) => q("update public.profiles set signature = $2 where id = $1", [member.id, "משה החבר\n{שם פרטי}\u202E 050-1234567  "]));
    const lead = await insertLead(member.id, org, { full_name: "רון לוי", email: "ron@example.test", owner_id: member.id });
    const t = await template(org, { type: "requested_document", body: "שלום {שם פרטי}\n\n" });
    const job = await prepared(org, { channel: "email", message_type: "requested_document", template_id: t, lead_id: lead, reply_to_user_id: member.id });
    const answer = await compose(job);
    expect(answer.text).toBe("שלום רון\n\nמשה החבר\n{שם פרטי} 050-1234567");
    // never listed as a link
    expect(answer.links).toEqual([]);
    // an automation's email (no person) carries none
    const auto = await prepared(org, { channel: "email", message_type: "requested_document", template_id: t, lead_id: lead, automation_id: t });
    expect((await compose(auto)).text).toBe("שלום רון\n\n");
    // the person no longer an active member: none
    await asAdmin((q) => q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [org, member.id]));
    const gone = await prepared(org, { channel: "email", message_type: "requested_document", template_id: t, lead_id: lead, reply_to_user_id: member.id });
    expect((await compose(gone)).text).toBe("שלום רון\n\n");
    await asAdmin((q) => q("update public.memberships set status = 'active' where organization_id = $1 and user_id = $2", [org, member.id]));
    // a service email of 1,990 characters plus the signature passes the 2,000 cap no more: too_long
    const long = await template(org, { type: "requested_document", body: "א".repeat(1990) });
    const over = await prepared(org, { channel: "email", message_type: "requested_document", template_id: long, lead_id: lead, reply_to_user_id: member.id });
    expect(await compose(over)).toEqual({ refused: "too_long" });
  });

  it("stands before the marketing envelope's lines", async () => {
    await asUser(owner.id, (q) => q("update public.profiles set signature = 'נועה' where id = $1", [owner.id]));
    const lead = await insertLead(owner.id, org, { full_name: "רון לוי", email: "ron-m@example.test", owner_id: owner.id });
    await asAdmin((q) =>
      q("insert into public.consents (organization_id, lead_id, channel, state, source, method) values ($1, $2, 'email', 'granted', 'manual', 'בשיחה')", [org, lead]),
    );
    const t = await template(org, { type: "marketing", body: "מבצע {שם פרטי}" });
    const job = await prepared(org, { channel: "email", message_type: "marketing", template_id: t, lead_id: lead, reply_to_user_id: owner.id });
    const text = String((await compose(job)).text);
    const lines = text.split("\n");
    expect(lines[0]).toBe("מבצע רון");
    expect(lines.indexOf("נועה")).toBeGreaterThan(0);
    expect(lines.indexOf("נועה")).toBeLessThan(lines.findIndex((l) => l.startsWith("להסרה מרשימת התפוצה")));
    expect(text).not.toContain(String.fromCharCode(1));
  });
});

describe("EML-06: a card email at a chosen time", () => {
  let owner: { id: string }, member: { id: string }, other: { id: string }, viewer: { id: string }, outsider: { id: string };
  let org: string, lead: string, t: string;
  const later = "date_trunc('hour', now()) + interval '3 hours'";

  const sendAt = (user: string, at: string, record = lead) =>
    asUser(user, async (q) => (await q<{ r: Answer }>(`select public.record_email_send_at($1, 'lead', $2, $3, ${at}) as r`, [org, record, t])).rows[0].r);
  const queue = (user: string) =>
    asUser(user, async (q) => (await q<{ r: Answer[] }>("select public.record_email_queue($1, 'lead', $2) as r", [org, lead])).rows[0].r);
  const cancel = (user: string, job: string) =>
    asUser(user, async (q) => (await q<{ r: Answer }>("select public.record_email_cancel($1, $2) as r", [org, job])).rows[0].r);
  const jobsOf = () => asAdmin(async (q) => (await q<{ n: string }>("select count(*)::text as n from app.jobs where organization_id = $1", [org])).rows[0].n);

  beforeAll(async () => {
    owner = await createUser("esched-owner");
    org = await createOrg(owner.id, "עסק התזמון");
    member = await addMember(org, owner.id, "member", "esched-member");
    other = await addMember(org, owner.id, "member", "esched-other");
    viewer = await addMember(org, owner.id, "viewer", "esched-viewer");
    outsider = await createUser("esched-outsider");
    await createOrg(outsider.id, "עסק זר");
    lead = await insertLead(member.id, org, { full_name: "רון לוי", email: "ron-s@example.test", owner_id: member.id });
    t = await template(org, { type: "requested_document", body: "שלום {שם פרטי}" });
  });

  it("queues the card's email for the chosen time; nobody claims it before then", async () => {
    const answer = await sendAt(member.id, later);
    expect(answer.job_id).toBeTypeOf("string");
    const row = await asAdmin(
      async (q) => (await q<{ ok: boolean; s: boolean }>("select next_run_at = scheduled_at as ok, scheduled_at > now() as s from app.jobs where id = $1", [answer.job_id])).rows[0],
    );
    expect(row).toEqual({ ok: true, s: true });
    const claimed = await asService(async (q) => (await q<{ r: Claimed[] }>("select public.claim_jobs(array['message.send'], 100) as r")).rows[0].r);
    expect(claimed.map((c) => c.id)).not.toContain(answer.job_id);
    const mine = (await queue(member.id)).find((e) => e.job_id === answer.job_id);
    expect(mine).toMatchObject({ state: "scheduled", cancellable: true, reason: null });
    expect(mine?.scheduled_at).toBeTypeOf("string");
    // a colleague who reads the record sees it, but may not cancel it; an owner may
    if ((await queue(other.id)).length > 0) expect((await queue(other.id)).find((e) => e.job_id === answer.job_id)?.cancellable).toBe(false);
    expect((await queue(owner.id)).find((e) => e.job_id === answer.job_id)?.cancellable).toBe(true);
  });

  it("refuses a time in the past, off the 5-minute mark or beyond 30 days, and queues nothing then", async () => {
    const before = await jobsOf();
    for (const at of ["now() - interval '5 minutes'", `${later} + interval '2 minutes'`, `${later} + interval '30 seconds'`, `${later} + interval '32 days'`]) {
      const e = await pgError(sendAt(member.id, at));
      expect(e.hint, at).toBe("record_email:send_at");
    }
    expect(await jobsOf()).toBe(before);
  });

  it("moves only the caller's own email queued in the same transaction", async () => {
    const answer = await sendAt(member.id, later);
    // another transaction (even the sender's own): refused
    const e = await pgError(asUser(member.id, (q) => q(`select app.record_email_schedule_job($1, $2, ${later} + interval '1 hour')`, [org, answer.job_id])));
    expect(e.code).toBe("42501");
    // a job of someone else, queued in this transaction by the owner's send
    const e2 = await pgError(
      asUser(owner.id, async (q) => {
        const r = (await q<{ r: Answer }>("select public.record_email_send($1, 'lead', $2, $3) as r", [org, lead, t])).rows[0].r;
        await q("select set_config('request.jwt.claims', json_build_object('sub', $1::text, 'role', 'authenticated')::text, true)", [member.id]);
        await q(`select app.record_email_schedule_job($1, $2, ${later})`, [org, r.job_id]);
      }),
    );
    expect(e2.code).toBe("42501");
    // never public
    const e3 = await pgError(asUser(member.id, (q) => q(`select public.record_email_schedule_job($1, $2, ${later})`, [org, answer.job_id])));
    expect(e3.code).toBe("42883");
  });

  it("is cancelled by its sender or an owner while it waits, never by a colleague, a viewer or an outsider", async () => {
    const answer = await sendAt(member.id, later);
    const job = String(answer.job_id);
    expect((await pgError(cancel(other.id, job))).code).toBe("42501");
    expect((await pgError(cancel(viewer.id, job))).code).toBe("42501");
    expect((await pgError(cancel(outsider.id, job))).code).toBe("42501");
    expect(await cancel(member.id, job)).toEqual({ ok: true });
    expect(await cancel(member.id, job)).toEqual({ ok: false, reason: "not_waiting" });
    const row = await asAdmin(async (q) => (await q<{ status: string; last_error: string }>("select status, last_error from app.jobs where id = $1", [job])).rows[0]);
    expect(row).toEqual({ status: "refused", last_error: "refused:scheduled_cancelled" });
    expect((await queue(member.id)).find((e) => e.job_id === job)).toMatchObject({ state: "not_sent", reason: "cancelled", cancellable: false });
    const audit = await asAdmin(
      async (q) => (await q<{ n: string }>("select count(*)::text as n from public.audit_log where action = 'email_cancelled' and entity_id = $1 and changes ->> 'job_id' = $2", [lead, job])).rows[0].n,
    );
    expect(audit).toBe("1");
    // the owner cancels another one; an email sent now (not scheduled) is not cancelled here
    const second = await sendAt(member.id, later);
    expect(await cancel(owner.id, String(second.job_id))).toEqual({ ok: true });
    const now = await asUser(member.id, async (q) => (await q<{ r: Answer }>("select public.record_email_send($1, 'lead', $2, $3) as r", [org, lead, t])).rows[0].r);
    expect((await pgError(cancel(member.id, String(now.job_id)))).code).toBe("42501");
  });
});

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
    // review L3: a service email of 1,990 characters plus the signature passes the 2,000 cap no more, only because of the
    // signature: signature_too_long (the person can shorten it); the same email without a signature goes
    const long = await template(org, { type: "requested_document", body: "א".repeat(1990) });
    const over = await prepared(org, { channel: "email", message_type: "requested_document", template_id: long, lead_id: lead, reply_to_user_id: member.id });
    expect(await compose(over)).toEqual({ refused: "signature_too_long" });
    const unsigned = await prepared(org, { channel: "email", message_type: "requested_document", template_id: long, lead_id: lead, automation_id: long });
    expect(String((await compose(unsigned)).text)).toHaveLength(1990);
  });

  it("is dropped from a service email when it holds an outside link; a marketing email keeps it (review L3)", async () => {
    await asUser(member.id, (q) => q("update public.profiles set signature = $2 where id = $1", [member.id, "משה\nhttps://evil-site.co.il/x"]));
    const lead = await insertLead(member.id, org, { full_name: "רון לוי", email: "ron-l3@example.test", owner_id: member.id });
    const t = await template(org, { type: "requested_document", body: "שלום {שם פרטי}" });
    const job = await prepared(org, { channel: "email", message_type: "requested_document", template_id: t, lead_id: lead, reply_to_user_id: member.id });
    expect((await compose(job)).text).toBe("שלום רון");
    // an email to the business's own site is not an outside link
    await asAdmin((q) => q("update public.organizations set website = 'https://my-shop.co.il' where id = $1", [org]));
    await asUser(member.id, (q) => q("update public.profiles set signature = $2 where id = $1", [member.id, "משה\nhttps://my-shop.co.il/about"]));
    const ownSite = await prepared(org, { channel: "email", message_type: "requested_document", template_id: t, lead_id: lead, reply_to_user_id: member.id });
    expect((await compose(ownSite)).text).toBe("שלום רון\n\nמשה\nhttps://my-shop.co.il/about");
    await asUser(member.id, (q) => q("update public.profiles set signature = $2 where id = $1", [member.id, "משה\nhttps://evil-site.co.il/x"]));
    await asAdmin(async (q) => {
      await q("insert into public.consents (organization_id, lead_id, channel, state, source, method) values ($1, $2, 'email', 'granted', 'manual', 'בדיקה')", [org, lead]);
    });
    const m = await template(org, { type: "marketing", body: "מבצע {שם פרטי}" });
    const mj = await prepared(org, { channel: "email", message_type: "marketing", template_id: m, lead_id: lead, reply_to_user_id: member.id });
    expect(String((await compose(mj)).text)).toContain("https://evil-site.co.il/x");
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

  it("is cancelled only while it was never tried (review L6)", async () => {
    const answer = await sendAt(member.id, later);
    const job = String(answer.job_id);
    await asAdmin((q) => q("update app.jobs set attempts = 1 where id = $1", [job]));
    expect(await cancel(member.id, job)).toEqual({ ok: false, reason: "not_waiting" });
    expect((await queue(member.id)).find((e) => e.job_id === job)).toMatchObject({ cancellable: false });
    expect(await asAdmin(async (q) => (await q<{ s: string }>("select status as s from app.jobs where id = $1", [job])).rows[0].s)).toBe("queued");
    await asAdmin((q) => q("update app.jobs set status = 'done' where id = $1", [job]));
  });

  it("is refused at its turn when the person who scheduled it is no longer an active member (review M2)", async () => {
    const answer = await sendAt(member.id, later);
    const job = String(answer.job_id);
    await asAdmin((q) => q("update app.jobs set next_run_at = now() - interval '1 second' where id = $1", [job]));
    const claimed = await claim(job);
    await asAdmin((q) => q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [org, member.id]));
    expect(await compose(claimed)).toEqual({ refused: "sender_gone" });
    await asAdmin((q) => q("update public.memberships set status = 'active' where organization_id = $1 and user_id = $2", [org, member.id]));
    // an email sent at once keeps the old rule: it goes, without the signature
    const nowJob = await asUser(member.id, async (q) => (await q<{ r: Answer }>("select public.record_email_send($1, 'lead', $2, $3) as r", [org, lead, t])).rows[0].r);
    const nowClaimed = await claim(String(nowJob.job_id));
    await asAdmin((q) => q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [org, member.id]));
    expect((await compose(nowClaimed)).to).toBe("ron-s@example.test");
    await asAdmin((q) => q("update public.memberships set status = 'active' where organization_id = $1 and user_id = $2", [org, member.id]));
    // the worker ends the refused job without a provider; the card names the reason
    await asAdmin((q) =>
      q("update app.jobs set status = 'dead', lease_id = null, locked_until = null, provider = null, provider_error_code = 'sender_gone', last_error = 'refused sender_gone' where id = $1", [job]),
    );
    expect((await queue(member.id)).find((e) => e.job_id === job)).toMatchObject({ state: "not_sent", reason: "sender_gone" });
  });
});

describe("EML-06, owner (782) א: open and click counts, off by default", () => {
  let owner: { id: string }, member: { id: string }, ownerB: { id: string };
  let org: string, orgB: string, lead: string, t: string;

  const track = (token: string, kind: string, ip: string | null = null) =>
    asService(async (q) => (await q<{ r: Answer }>("select public.email_track($1, $2, $3) as r", [token, kind, ip])).rows[0].r);
  const tokenOf = (url: unknown) => String(url).split("/").pop() as string;
  const setSwitch = (o: string, on: boolean) =>
    asAdmin((q) =>
      q(
        "insert into public.org_message_settings (organization_id, email_tracking) values ($1, $2) on conflict (organization_id) do update set email_tracking = excluded.email_tracking",
        [o, on],
      ),
    );
  const cardJob = () => prepared(org, { channel: "email", message_type: "requested_document", template_id: t, lead_id: lead, reply_to_user_id: member.id });
  const stats = (job: string) =>
    asAdmin(async (q) => (await q<{ opens: number; clicks: number; org: string }>("select opens, clicks, organization_id as org from app.email_tracking_stats where job_id = $1", [job])).rows[0]);

  beforeAll(async () => {
    owner = await createUser("etrack-owner");
    org = await createOrg(owner.id, "עסק המעקב");
    member = await addMember(org, owner.id, "member", "etrack-member");
    ownerB = await createUser("etrack-owner-b");
    orgB = await createOrg(ownerB.id, "עסק אחר");
    lead = await insertLead(member.id, org, { full_name: "רון לוי", email: "ron-t@example.test", owner_id: member.id });
    t = await template(org, { type: "requested_document", body: "שלום {שם פרטי}" });
  });
  beforeEach(() => asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null where status in ('queued', 'failed', 'running')")));

  it("is off by default: nothing is added and no token is made", async () => {
    const on = await asAdmin(async (q) => (await q<{ d: string }>("select column_default as d from information_schema.columns where table_name = 'org_message_settings' and column_name = 'email_tracking'")).rows[0].d);
    expect(on).toBe("false");
    const job = await cardJob();
    const answer = await compose(job);
    expect(answer.to).toBe("ron-t@example.test");
    expect(answer).not.toHaveProperty("tracking");
    expect(await asAdmin(async (q) => (await q<{ n: string }>("select count(*)::text as n from app.email_tracking_tokens where job_id = $1", [job.id])).rows[0].n)).toBe("0");
  });

  it("only owners and admins switch it on", async () => {
    const rows = await asUser(member.id, async (q) => {
      const r = await q("update public.org_message_settings set email_tracking = true where organization_id = $1 returning 1", [org]).catch(() => ({ rows: [] }));
      return r.rows.length;
    });
    expect(rows).toBe(0);
    await asUser(owner.id, (q) =>
      q(
        "insert into public.org_message_settings (organization_id, email_tracking) values ($1, true) on conflict (organization_id) do update set email_tracking = excluded.email_tracking",
        [org],
      ),
    );
    expect(await asUser(member.id, async (q) => (await q<{ e: boolean }>("select email_tracking as e from public.org_message_settings where organization_id = $1", [org])).rows[0].e)).toBe(true);
  });

  it("adds a pixel while on; only the token's hash is kept, and counts opens without anything of the visitor", async () => {
    await setSwitch(org, true);
    const job = await cardJob();
    const answer = await compose(job);
    const tracking = answer.tracking as { open: string; links: Record<string, string> };
    expect(tracking.open).toMatch(/^https:\/\/mexuz\.test\/api\/email\/o\/[0-9a-f]{64}$/);
    // the card's minted links are our own pages: never rewritten
    expect(tracking.links).toEqual({});
    const token = tokenOf(tracking.open);
    const kept = await asAdmin(async (q) => (await q<Record<string, unknown>>("select * from app.email_tracking_tokens where job_id = $1", [job.id])).rows);
    expect(kept).toHaveLength(1);
    expect(JSON.stringify(kept)).not.toContain(token);
    expect(Object.keys(kept[0]).sort()).toEqual([
      "contact_id", "created_at", "job_id", "kind", "lead_id", "lease_id", "organization_id", "target_url", "token_sha256", "window_hits", "window_start",
    ]);
    expect(kept[0]).toMatchObject({ lead_id: lead, contact_id: null });
    expect(await track(token, "open", "a".repeat(64))).toEqual({ status: "ok" });
    expect(await track(token, "open")).toEqual({ status: "ok" });
    // a token used as the other kind, or a wrong one: not found, nothing counted
    expect(await track(token, "click")).toEqual({ status: "not_found" });
    expect(await track("0".repeat(64), "open")).toEqual({ status: "not_found" });
    expect(await track("../x", "open")).toEqual({ status: "not_found" });
    expect(await stats(job.id)).toEqual({ opens: 2, clicks: 0, org });
    const counted = await asAdmin(async (q) => (await q<Record<string, unknown>>("select * from app.email_tracking_stats where job_id = $1", [job.id])).rows[0]);
    expect(Object.keys(counted).sort()).toEqual([
      "clicks", "contact_id", "email_at", "first_click_at", "first_open_at", "job_id", "last_click_at", "last_open_at", "lead_id", "opens", "organization_id",
    ]);
    expect(counted).toMatchObject({ lead_id: lead, contact_id: null });
    // the card's list shows the counts to readers of the record; another business reads nothing of it
    const list = await asUser(member.id, async (q) => (await q<{ r: Answer[] }>("select public.record_email_queue($1, 'lead', $2) as r", [org, lead])).rows[0].r);
    expect(list.find((e) => e.job_id === job.id)).toMatchObject({ opens: 2, clicks: 0 });
    expect(await asUser(ownerB.id, async (q) => (await q<{ r: Answer[] }>("select public.record_email_queue($1, 'lead', $2) as r", [org, lead])).rows[0].r)).toEqual([]);
    // nothing is counted for another business, which has its switch on too
    await setSwitch(orgB, true);
    expect(await asAdmin(async (q) => (await q<{ n: string }>("select count(*)::text as n from app.email_tracking_stats where organization_id = $1", [orgB])).rows[0].n)).toBe("0");
    // turned off: the pixel still answers, nothing more is counted
    await setSwitch(org, false);
    expect(await track(token, "open")).toEqual({ status: "ok" });
    expect((await stats(job.id)).opens).toBe(2);
    await setSwitch(org, true);
  });

  it("tracks only a card email; an automation's, a quote's or any other server email gets nothing (review M3)", async () => {
    const auto = await prepared(org, { channel: "email", message_type: "requested_document", template_id: t, lead_id: lead, automation_id: t });
    expect(await compose(auto)).not.toHaveProperty("tracking");
    expect(await asAdmin(async (q) => (await q<{ r: boolean }>("select app.email_tracking_card_job($1::jsonb) as r", [
      JSON.stringify({ channel: "email", message_type: "requested_document", lead_id: lead, reply_to_user_id: member.id, quote_id: lead }),
    ])).rows[0].r)).toBe(false);
    expect(await asAdmin(async (q) => (await q<{ r: boolean }>("select app.email_tracking_card_job($1::jsonb) as r", [
      JSON.stringify({ channel: "email", message_type: "collection", contact_id: lead, reply_to_user_id: member.id, recurring_charge_id: lead }),
    ])).rows[0].r)).toBe(false);
    expect(await asAdmin(async (q) => (await q<{ n: string }>("select count(*)::text as n from app.email_tracking_tokens where job_id = $1", [auto.id])).rows[0].n)).toBe("0");
  });

  it("makes a click token only for the stored review link of a review request; never a card-update or payment page (review M1)", async () => {
    const job = await cardJob();
    await compose(job);
    const lease = await asAdmin(async (q) => (await q<{ l: string }>("select lease_id as l from app.jobs where id = $1", [job.id])).rows[0].l);
    // a second set for the same lease is never made
    expect(await asAdmin(async (q) => (await q<{ r: Answer | null }>("select app.email_tracking_mint($1, $2, $3, '[]'::jsonb) as r", [job.id, lease, SITE])).rows[0].r)).toBeNull();
    await asAdmin((q) =>
      q("insert into public.review_request_settings (organization_id, review_url) values ($1, 'https://g.page/r/review-me') on conflict (organization_id) do update set review_url = excluded.review_url", [org]),
    );
    const outside = ["https://g.page/r/review-me", "https://pay.provider.example/card/update/abc", `${SITE}/f/quote/abc`, "https://shop.example/offer"];
    const mint = async (job: Claimed) =>
      asAdmin(async (q) => (await q<{ r: { open: string; links: Record<string, string> } }>("select app.email_tracking_mint($1, $2, $3, $4::jsonb) as r", [job.id, job.lease, SITE, JSON.stringify(outside)])).rows[0].r);
    // not a review request: no click token, whatever the composer listed (the business keeps no CMP-03 list here; since owner
    // (1058) ב a card email's listed links are wrapped by that list, test 619)
    expect((await mint(await cardJob())).links).toEqual({});
    const review = await prepared(org, { channel: "email", message_type: "review_request", template_id: t, lead_id: lead, reply_to_user_id: member.id });
    const minted = await mint(review);
    expect(Object.keys(minted.links)).toEqual(["https://g.page/r/review-me"]);
    const targets = await asAdmin(async (q) => (await q<{ u: string }>("select target_url as u from app.email_tracking_tokens where target_url is not null")).rows.map((r) => r.u));
    expect(targets.every((u) => u === "https://g.page/r/review-me")).toBe(true);
    expect(targets).not.toContain("https://pay.provider.example/card/update/abc");
    const click = tokenOf(minted.links["https://g.page/r/review-me"]);
    expect(await track(click, "click", "b".repeat(64))).toEqual({ status: "ok", url: "https://g.page/r/review-me" });
    expect(await track(click, "open")).toEqual({ status: "not_found" });
    expect(await stats(review.id)).toMatchObject({ opens: 0, clicks: 1 });
    // the platform's outside-link switch: a click is not found and not counted
    await asAdmin((q) => q("insert into app.qr_external_blocks (organization_id, blocked, reason) values ($1, true, 'בדיקה') on conflict (organization_id) do update set blocked = true", [org]));
    expect(await track(click, "click")).toEqual({ status: "not_found" });
    expect((await stats(review.id)).clicks).toBe(1);
    await asAdmin((q) => q("update app.qr_external_blocks set blocked = false where organization_id = $1", [org]));
    // older than 180 days: the click still goes to its target, uncounted; the pixel is not found (review L4)
    await asAdmin((q) => q("update app.email_tracking_tokens set created_at = now() - interval '181 days' where job_id = $1", [review.id]));
    expect(await track(click, "click")).toEqual({ status: "ok", url: "https://g.page/r/review-me" });
    expect((await stats(review.id)).clicks).toBe(1);
    expect(await track(tokenOf(minted.open), "open")).toEqual({ status: "not_found" });
  });

  it("limits 60 a token and 300 a sender in 10 minutes", async () => {
    const job = await cardJob();
    const token = tokenOf((((await compose(job)).tracking) as { open: string }).open);
    for (let i = 0; i < 60; i += 1) expect(await track(token, "open")).toEqual({ status: "ok" });
    expect(await track(token, "open")).toEqual({ rate_limited: true });
    expect((await stats(job.id)).opens).toBe(60);
    const sender = "c".repeat(64);
    // review L2: the sender's bucket is scoped per business
    const fill = (o: string) =>
      asAdmin((q) =>
        q(
          "insert into app.email_tracking_counts (bucket, window_start, hits) values (((hashtextextended('email-track:' || $1 || ':' || $2, 0) % 4096) + 4096) % 4096, now(), 300) on conflict (bucket) do update set window_start = now(), hits = 300",
          [o, sender],
        ),
      );
    await asAdmin((q) => q("update app.email_tracking_counts set hits = 0"));
    await fill(orgB);
    const other = await cardJob();
    const otherToken = tokenOf((((await compose(other)).tracking) as { open: string }).open);
    expect(await track(otherToken, "open", sender)).toEqual({ status: "ok" });
    await fill(org);
    expect(await track(otherToken, "open", sender)).toEqual({ rate_limited: true });
  });

  it("gives the person export the counts of the person's emails, to owners and admins only (review M3)", async () => {
    const job = await cardJob();
    await track(tokenOf((((await compose(job)).tracking) as { open: string }).open), "open");
    const read = (user: string, o = org) =>
      asUser(user, async (q) => (await q<{ r: Answer[] }>("select public.email_tracking_of_person($1, $2::uuid[], '{}'::uuid[]) as r", [o, [lead]])).rows[0].r);
    const rows = await read(owner.id);
    expect(rows.length).toBeGreaterThan(0);
    expect(Object.keys(rows[0]).sort()).toEqual(["clicks", "contact_id", "email_at", "first_click_at", "first_open_at", "last_click_at", "last_open_at", "lead_id", "opens"]);
    expect(JSON.stringify(rows)).not.toMatch(/[0-9a-f]{64}/);
    expect(await read(member.id)).toEqual([]);
    expect(await read(ownerB.id)).toEqual([]);
    expect(await read(ownerB.id, orgB)).toEqual([]);
  });

  it("removes tokens and counts 13 months after the email, and with the person's lead (review M3)", async () => {
    const job = await cardJob();
    await track(tokenOf((((await compose(job)).tracking) as { open: string }).open), "open");
    const fresh = await cardJob();
    await track(tokenOf((((await compose(fresh)).tracking) as { open: string }).open), "open");
    await asAdmin(async (q) => {
      await q("update app.email_tracking_tokens set created_at = now() - interval '14 months' where job_id = $1", [job.id]);
      await q("update app.email_tracking_stats set email_at = now() - interval '14 months' where job_id = $1", [job.id]);
    });
    expect(await asAdmin(async (q) => (await q<{ n: number }>("select app.run_email_tracking_purge() as n")).rows[0].n)).toBeGreaterThanOrEqual(2);
    const left = (j: string) =>
      asAdmin(async (q) =>
        (await q<{ n: string }>("select ((select count(*) from app.email_tracking_tokens where job_id = $1) + (select count(*) from app.email_tracking_stats where job_id = $1))::text as n", [j])).rows[0].n,
      );
    expect(await left(job.id)).toBe("0");
    expect(await left(fresh.id)).toBe("2");
    // purging the lead takes its tokens and counts with it
    const gone = await insertLead(member.id, org, { full_name: "דנה", email: "dana-t@example.test", owner_id: member.id });
    const goneJob = await prepared(org, { channel: "email", message_type: "requested_document", template_id: t, lead_id: gone, reply_to_user_id: member.id });
    await track(tokenOf((((await compose(goneJob)).tracking) as { open: string }).open), "open");
    expect(await left(goneJob.id)).toBe("2");
    await asAdmin((q) => q("delete from public.leads where id = $1", [gone]));
    expect(await left(goneJob.id)).toBe("0");
  });

  it("is for the service role only; no client reads a token or a count", async () => {
    expect((await pgError(asUser(owner.id, (q) => q("select public.email_track($1, 'open', null)", ["0".repeat(64)])))).code).toBe("42501");
    for (const table of ["app.email_tracking_tokens", "app.email_tracking_stats", "app.email_tracking_counts"]) {
      expect((await pgError(asUser(owner.id, (q) => q(`select * from ${table}`)))).code, table).toBe("42501");
      expect((await pgError(asService((q) => q(`select * from ${table}`)))).code, table).toBe("42501");
    }
    expect((await pgError(asService((q) => q("select app.email_tracking_mint(null, null, null, null)")))).code).toBe("42501");
  });
});

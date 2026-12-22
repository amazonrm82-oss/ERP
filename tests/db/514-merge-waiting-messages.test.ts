import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser, insertLead } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = Record<string, unknown>;
type Claimed = { id: string; lease: string };

const KEY = "test-consent-key";
const envelope = (body: string) => `ps1.1.AAAAAAAAAAAAAAAA.${body}.BBBBBBBBBBBBBBBBBBBBBB`;

/**
 * RVW-209 (ד), owner's answer of 22 December 2026 (ב with an exception): a message still waiting to be sent to a merged
 * duplicate moves to the kept record (or the kept lead's contact when it is converted) only when the channel's address is the
 * same after normalization; otherwise it is cancelled (`refused:merged`), its count or charge goes back, the person who sent
 * it (or, when they left, the active owners and admins) gets one notice per merge, and the kept record's `merged` entry carries
 * the count. Another business is never touched.
 */
describe("a merge judges the duplicate's waiting messages (RVW-209 ד)", () => {
  let owner: U, member: U, outsider: U;
  let org: string, otherOrg: string;
  let number: string, otherNumber: string;
  let tpl: string;
  let seq = (process.pid % 100000) * 1000 + 700;
  const next = () => (seq += 1);
  const phone = () => `9725${String(60000000 + next()).slice(-8)}`;
  let savedPrices: Answer[] = [];
  let hadFake: string | null = null;

  const inbound = (num: string, messages: unknown[]) =>
    asService(async (q) => (await q<{ r: Answer }>("select public.whatsapp_inbound($1, $2, '[]') as r", [num, JSON.stringify(messages)])).rows[0].r);
  const connect = async (who: U, o: string, num: string) => {
    const id = await asUser(who.id, async (q) => {
      const made = (
        await q<{ id: string }>(
          "insert into public.integrations (organization_id, provider, external_id, name, config) values ($1, 'whatsapp_cloud', $2, 'המספר', '{}') returning id",
          [o, num],
        )
      ).rows[0].id;
      await q("select public.integration_secret_set($1, $2, $3, 1)", [o, made, envelope(`VG9rZW4${o.slice(0, 4)}`)]);
      return made;
    });
    await asAdmin((q) => q("update public.integrations set verified_at = now() where id = $1", [id]));
  };
  const load = (o: string, amount: number) => asAdmin((q) => q("select app.whatsapp_balance_move($1, 'grant', $2, null, null, null, null)", [o, amount]));
  const send = (who: U, o: string, kind: string, record: string, text: string | null, template: string | null = null, vars: string[] | null = null) =>
    asUser(who.id, async (q) => (await q<{ r: Answer }>("select public.whatsapp_send($1, $2, $3, $4, $5, $6) as r", [o, kind, record, text, template, vars])).rows[0].r);
  const approvedTemplate = async (who: U, o: string) => {
    const id = await asUser(who.id, async (q) =>
      (
        await q<{ id: string }>(
          "insert into public.whatsapp_cloud_templates (organization_id, name, language, category, body) values ($1, $2, 'he', 'utility', 'התור שלך נקבע.') returning id",
          [o, `merge_${next()}`],
        )
      ).rows[0].id,
    );
    await asUser(who.id, (q) => q("select public.whatsapp_template_submit($1, $2)", [o, id]));
    return id;
  };
  const claim = async (jobId: string): Promise<Claimed> => {
    const rows = await asService(async (q) => (await q<{ r: Claimed[] }>("select public.claim_jobs(array['message.send'], 100, 120, array['whatsapp']) as r")).rows[0].r);
    const job = rows.find((r) => r.id === jobId);
    expect(job, "claimed").toBeDefined();
    await asAdmin((q) => q("update app.jobs set send_checked_lease = lease_id, usage_counted = true where id = $1", [jobId]));
    return job as Claimed;
  };
  const compose = (job: Claimed) =>
    asService(async (q) => (await q<{ r: Answer }>("select public.whatsapp_job_compose($1, $2) as r", [job.id, job.lease])).rows[0].r);
  const state = (jobId: string) =>
    asAdmin(async (q) =>
      (
        await q<{ payload: Answer; lead_id: string | null; contact_id: string | null }>(
          "select j.payload, s.lead_id, s.contact_id from app.jobs j left join app.whatsapp_sends s on s.job_id = j.id where j.id = $1",
          [jobId],
        )
      ).rows[0],
    );
  const merge = (type: "lead" | "contact", keep: string, dup: string) =>
    asUser(owner.id, (q) => q("select public.merge_records($1, $2, $3, $4, '{}')", [org, type, keep, dup]));
  const newContact = (o: string, who: U, name: string, tel: string, email: string | null = null) =>
    asUser(who.id, async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, phone, email) values ($1, $2, $3, $4) returning id", [o, name, `+${tel}`, email])).rows[0].id,
    );
  const enqueue = (o: string, payload: Answer) =>
    asAdmin(async (q) => (await q<{ id: string }>("select app.enqueue_job($1, 'message.send', $2::jsonb) as id", [o, JSON.stringify(payload)])).rows[0].id);
  const job = (id: string) =>
    asAdmin(async (q) =>
      (await q<{ status: string; last_error: string | null; payload: Answer; usage_counted: boolean }>("select status, last_error, payload, usage_counted from app.jobs where id = $1", [id])).rows[0],
    );
  const notices = (keepId: string) =>
    asAdmin(async (q) =>
      (
        await q<{ user_id: string; title: string; body: string; entity_type: string }>(
          "select user_id, title, body, entity_type from public.notifications where organization_id = $1 and entity_id = $2 and title like '%הרשומה מוזגה%' order by user_id",
          [org, keepId],
        )
      ).rows,
    );
  const mergedCount = (keepId: string, kind: "lead" | "contact") =>
    asAdmin(async (q) =>
      (
        await q<{ n: number | null }>(
          `select (metadata ->> 'waiting_messages_cancelled')::integer as n from public.activities
            where organization_id = $1 and ${kind}_id = $2 and type = 'system' and metadata ? 'merged_id'`,
          [org, keepId],
        )
      ).rows[0]?.n ?? null,
    );
  const walletBalance = (o: string) =>
    asAdmin(async (q) => Number((await q<{ b: string }>("select balance_agorot as b from app.whatsapp_balances where organization_id = $1", [o])).rows[0].b));
  const smsBalance = (o: string) =>
    asAdmin(async (q) => (await q<{ b: number }>("select balance as b from app.sms_balances where organization_id = $1", [o])).rows[0].b);

  beforeAll(async () => {
    owner = await createUser("wsm-owner");
    org = await createOrg(owner.id, "עסק מיזוג שליחות");
    member = await addMember(org, owner.id, "member", "wsm-member");
    outsider = await createUser("wsm-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    number = String(300000000000 + next());
    otherNumber = String(300000000000 + next());
    await connect(owner, org, number);
    await connect(outsider, otherOrg, otherNumber);
    await asAdmin(async (q) => {
      savedPrices = (await q<Answer>("select category, meta_cost_agorot, price_agorot from app.whatsapp_prices")).rows;
      hadFake = (await q<{ v: string }>("select value as v from app.settings where key = 'whatsapp_templates_fake'")).rows[0]?.v ?? null;
      await q("insert into app.settings (key, value) values ('whatsapp_templates_fake', 'on') on conflict (key) do update set value = excluded.value");
      await q("insert into app.settings (key, value) values ('consent_hash_key', $1) on conflict (key) do update set value = excluded.value", [KEY]);
      for (const [c, p] of [["service", 10], ["utility", 20], ["marketing", 50], ["authentication", 30]] as const) {
        await q(
          `insert into app.whatsapp_prices (category, meta_cost_agorot, price_agorot) values ($1, $2, $2)
           on conflict (category) do update set price_agorot = excluded.price_agorot`,
          [c, p],
        );
      }
    });
    await load(org, 10000);
    await load(otherOrg, 10000);
    tpl = await approvedTemplate(owner, org);
  });
  afterAll(async () => {
    await asAdmin(async (q) => {
      await q("delete from app.whatsapp_prices");
      for (const p of savedPrices) {
        await q("insert into app.whatsapp_prices (category, meta_cost_agorot, price_agorot) values ($1, $2, $3)", [p.category, p.meta_cost_agorot, p.price_agorot]);
      }
      if (hadFake === null) await q("delete from app.settings where key = 'whatsapp_templates_fake'");
      else await q("update app.settings set value = $1 where key = 'whatsapp_templates_fake'", [hadFake]);
    });
  });

  it("a WhatsApp template to a duplicate lead with another number is cancelled, its charge refunded and its sender told once", async () => {
    const keep = await insertLead(member.id, org, { full_name: "נשמר", phone: `+${phone()}`, owner_id: member.id });
    const dup = await insertLead(member.id, org, { full_name: "כפיל", phone: `+${phone()}`, owner_id: member.id });
    const charged = (await send(member, org, "lead", dup, null, tpl, [])).job_id as string;
    // the first one was composed (and charged) and is waiting for its retry
    const before = await walletBalance(org);
    const c = await claim(charged);
    expect(await compose(c)).toMatchObject({ kind: "template" });
    expect(await walletBalance(org)).toBeLessThan(before);
    await asAdmin((q) => q("update app.jobs set status = 'failed', lease_id = null, locked_until = null where id = $1", [charged]));
    const second = (await send(member, org, "lead", dup, null, tpl, [])).job_id as string;

    // another business's waiting send on its own lead
    const otherTpl = await approvedTemplate(outsider, otherOrg);
    const otherLead = await insertLead(outsider.id, otherOrg, { full_name: "זר", phone: `+${phone()}`, owner_id: outsider.id });
    const otherJob = (await send(outsider, otherOrg, "lead", otherLead, null, otherTpl, [])).job_id as string;
    const otherBefore = await state(otherJob);

    await merge("lead", keep, dup);
    for (const id of [charged, second]) {
      expect(await job(id)).toMatchObject({ status: "refused", last_error: "refused:merged", usage_counted: false });
      // the send row stays (on the kept record) so the sweep empties its text
      expect(await state(id)).toMatchObject({ lead_id: keep });
    }
    expect(await walletBalance(org)).toBe(before);
    expect(await notices(keep)).toEqual([
      { user_id: member.id, title: "2 הודעות לא נשלחו: הרשומה מוזגה", body: "אפשר לשלוח שוב מהרשומה שנשארת.", entity_type: "lead" },
    ]);
    expect(await mergedCount(keep, "lead")).toBe(2);
    expect(await state(otherJob)).toEqual(otherBefore);
    expect((await job(otherJob)).status).toBe("queued");
  });

  it("a WhatsApp template moves when the numbers are the same, and is composed for the kept lead", async () => {
    const tel = phone();
    const keep = await insertLead(member.id, org, { full_name: "נשמר זהה", phone: `+${tel}`, owner_id: member.id });
    const dup = await insertLead(member.id, org, { full_name: "כפיל זהה", phone: `+${tel}`, owner_id: member.id });
    const jobId = (await send(member, org, "lead", dup, null, tpl, [])).job_id as string;

    await merge("lead", keep, dup);
    const moved = await state(jobId);
    expect(moved).toMatchObject({ lead_id: keep, contact_id: null });
    expect(moved.payload).toEqual({ channel: "whatsapp", lead_id: keep, message_type: "requested_document", sent_by_user_id: member.id });
    expect(await notices(keep)).toEqual([]);
    expect(await mergedCount(keep, "lead")).toBeNull();
    const c = await claim(jobId);
    expect(await compose(c)).toMatchObject({ to: `+${tel}`, kind: "template", phone_number_id: number });
  });

  it("free text inside the window moves with the duplicate's inbound texts and goes to the number the customer wrote from", async () => {
    const from = phone();
    const dup = await insertLead(member.id, org, { full_name: "כפיל טקסט", phone: `+${from}`, owner_id: member.id });
    await inbound(number, [{ id: `wamid.MS${next()}=`, from, type: "text", body: "היי" }]);
    const keep = await insertLead(member.id, org, { full_name: "נשמר טקסט", phone: `+${from}`, owner_id: member.id });
    const jobId = (await send(member, org, "lead", dup, "תשובה")).job_id as string;

    await merge("lead", keep, dup);
    expect(await state(jobId)).toMatchObject({ lead_id: keep, payload: { lead_id: keep } });
    const c = await claim(jobId);
    expect(await compose(c)).toMatchObject({ to: `+${from}`, kind: "text", text: "תשובה" });
  });

  it("a kept lead that is converted takes a same-number send onto its contact (RVW-196's branch), another number is cancelled", async () => {
    const tel = phone();
    const contact = await newContact(org, owner, "איש הקשר", tel);
    const keep = await insertLead(owner.id, org, { full_name: "נשמר מומר" });
    await asAdmin((q) => q("update public.leads set converted_at = now(), converted_contact_id = $2 where id = $1", [keep, contact]));
    const dup = await insertLead(member.id, org, { full_name: "כפיל מומר", phone: `+${tel}`, owner_id: member.id });
    const jobId = (await send(member, org, "lead", dup, null, tpl, [])).job_id as string;

    await merge("lead", keep, dup);
    const moved = await state(jobId);
    expect(moved).toMatchObject({ lead_id: null, contact_id: contact });
    expect(moved.payload).toEqual({ channel: "whatsapp", contact_id: contact, message_type: "requested_document", sent_by_user_id: member.id });
    const c = await claim(jobId);
    expect(await compose(c)).toMatchObject({ to: `+${tel}`, kind: "template" });

    // the same branch with another number: cancelled, the notice leads to the contact
    const contact2 = await newContact(org, owner, "איש קשר שני", phone());
    const keep2 = await insertLead(owner.id, org, { full_name: "נשמר מומר 2" });
    await asAdmin((q) => q("update public.leads set converted_at = now(), converted_contact_id = $2 where id = $1", [keep2, contact2]));
    const dup2 = await insertLead(member.id, org, { full_name: "כפיל מומר 2", phone: `+${phone()}`, owner_id: member.id });
    const job2 = (await send(member, org, "lead", dup2, null, tpl, [])).job_id as string;
    await merge("lead", keep2, dup2);
    expect(await job(job2)).toMatchObject({ status: "refused", last_error: "refused:merged" });
    expect(await state(job2)).toMatchObject({ lead_id: null, contact_id: contact2 });
    expect(await notices(contact2)).toEqual([
      { user_id: member.id, title: "ההודעה לא נשלחה: הרשומה מוזגה", body: "אפשר לשלוח שוב מהרשומה שנשארת.", entity_type: "contact" },
    ]);
  });

  it("a contact merge: an ended job's row moves without its payload; a sender who left hands the notice to the owners and admins", async () => {
    const keep = await newContact(org, owner, "נשמר", phone());
    const dup = await newContact(org, owner, "כפיל", phone());
    const leaver = await addMember(org, owner.id, "member", "wsm-leaver");
    const admin = await addMember(org, owner.id, "admin", "wsm-admin");
    const waiting = (await send(leaver, org, "contact", dup, null, tpl, [])).job_id as string;
    const ended = (await send(member, org, "contact", dup, null, tpl, [])).job_id as string;
    await asAdmin((q) => q("update app.jobs set status = 'refused', finished_at = now(), last_error = 'refused:test' where id = $1", [ended]));
    await asAdmin((q) => q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [org, leaver.id]));

    await merge("contact", keep, dup);
    expect(await job(waiting)).toMatchObject({ status: "refused", last_error: "refused:merged" });
    expect(await state(ended)).toMatchObject({ contact_id: keep, payload: { contact_id: dup } });
    expect((await job(ended)).last_error).toBe("refused:test");
    const got = await notices(keep);
    expect(got.map((n) => n.user_id).sort()).toEqual([owner.id, admin.id].sort());
    expect(got.every((n) => n.title === "ההודעה לא נשלחה: הרשומה מוזגה" && n.entity_type === "contact")).toBe(true);
    expect(await mergedCount(keep, "contact")).toBe(1);
  });

  it("email: the same address (case and spaces folded) moves, another address is cancelled with its count given back", async () => {
    const keep = await newContact(org, owner, "נשמר מייל", phone(), "Keep.Me@Example.com");
    const dupSame = await newContact(org, owner, "כפיל מייל", phone(), "  keep.me@example.COM ");
    const same = await enqueue(org, { channel: "email", contact_id: dupSame, message_type: "requested_document", reply_to_user_id: member.id });
    await merge("contact", keep, dupSame);
    expect(await job(same)).toMatchObject({ status: "queued", payload: { contact_id: keep } });

    const keep2 = await newContact(org, owner, "נשמר מייל 2", phone(), "a@example.com");
    const dup2 = await newContact(org, owner, "כפיל מייל 2", phone(), "b@example.com");
    const other = await enqueue(org, { channel: "email", contact_id: dup2, message_type: "requested_document", reply_to_user_id: member.id });
    // counted by an earlier try's send check and composer, waiting its retry
    await asAdmin(async (q) => {
      await q("update app.jobs set status = 'failed', usage_counted = true, email_counted_on = current_date where id = $1", [other]);
      await q(
        `insert into app.message_usage_days (organization_id, channel, day, service, marketing) values ($1, 'email', current_date, 1, 0)
         on conflict (organization_id, channel, day) do update set service = app.message_usage_days.service + 1`,
        [org],
      );
    });
    const usedBefore = await asAdmin(async (q) =>
      (await q<{ s: number }>("select service as s from app.message_usage_days where organization_id = $1 and channel = 'email' and day = current_date", [org])).rows[0].s,
    );
    await merge("contact", keep2, dup2);
    expect(await job(other)).toMatchObject({ status: "refused", last_error: "refused:merged", usage_counted: false });
    const usedAfter = await asAdmin(async (q) =>
      (await q<{ s: number }>("select service as s from app.message_usage_days where organization_id = $1 and channel = 'email' and day = current_date", [org])).rows[0].s,
    );
    expect(usedAfter).toBe(usedBefore - 1);
    expect(await notices(keep2)).toEqual([
      { user_id: member.id, title: "ההודעה לא נשלחה: הרשומה מוזגה", body: "אפשר לשלוח שוב מהרשומה שנשארת.", entity_type: "contact" },
    ]);
  });

  it("SMS: the same number moves; another number is cancelled and its segments go back to the balance; an automation's tells nobody", async () => {
    await asAdmin((q) => q("select app.sms_balance_move($1, 'grant', 300, null, 300, null, null)", [org]));
    const tel = phone();
    const keep = await insertLead(member.id, org, { full_name: "נשמר SMS", phone: `+${tel}`, owner_id: member.id });
    const dupSame = await insertLead(member.id, org, { full_name: "כפיל SMS", phone: `+${tel}`, owner_id: member.id });
    const same = await enqueue(org, { channel: "sms", lead_id: dupSame, message_type: "requested_document", sent_by_user_id: member.id });
    await merge("lead", keep, dupSame);
    expect(await job(same)).toMatchObject({ status: "queued", payload: { lead_id: keep } });

    const keep2 = await insertLead(member.id, org, { full_name: "נשמר SMS 2", phone: `+${phone()}`, owner_id: member.id });
    const dup2 = await insertLead(member.id, org, { full_name: "כפיל SMS 2", phone: `+${phone()}`, owner_id: member.id });
    const person = await enqueue(org, { channel: "sms", lead_id: dup2, message_type: "requested_document", sent_by_user_id: member.id });
    const auto = await enqueue(org, { channel: "sms", lead_id: dup2, message_type: "requested_document", automation_id: "00000000-0000-4000-8000-000000000001" });
    const balance = await smsBalance(org);
    await asAdmin(async (q) => {
      await q("update app.jobs set sms_metered = true, usage_counted = true, sms_counted_on = current_date where id = $1", [person]);
      await q("select app.sms_balance_charge($1, 'שלום')", [person]);
      await q("update app.jobs set status = 'failed' where id = $1", [person]);
    });
    expect(await smsBalance(org)).toBe(balance - 1);

    await merge("lead", keep2, dup2);
    for (const id of [person, auto]) expect(await job(id)).toMatchObject({ status: "refused", last_error: "refused:merged" });
    expect(await smsBalance(org)).toBe(balance);
    // one notice, for the person's message only; the timeline counts both
    expect(await notices(keep2)).toEqual([
      { user_id: member.id, title: "ההודעה לא נשלחה: הרשומה מוזגה", body: "אפשר לשלוח שוב מהרשומה שנשארת.", entity_type: "lead" },
    ]);
    expect(await mergedCount(keep2, "lead")).toBe(2);
    const counted = await asAdmin(async (q) =>
      (await q<{ n: number }>("select pending as n from app.job_cancel_counts where organization_id = $1 and reason = 'merged'", [org])).rows[0]?.n ?? 0,
    );
    expect(counted).toBeGreaterThanOrEqual(2);
  });

  it("a running job with another number is never cancelled", async () => {
    const keep = await insertLead(member.id, org, { full_name: "נשמר רץ", phone: `+${phone()}`, owner_id: member.id });
    const dup = await insertLead(member.id, org, { full_name: "כפיל רץ", phone: `+${phone()}`, owner_id: member.id });
    const jobId = (await send(member, org, "lead", dup, null, tpl, [])).job_id as string;
    await claim(jobId);
    await merge("lead", keep, dup);
    expect(await job(jobId)).toMatchObject({ status: "running", payload: { lead_id: dup } });
    // the send row moved, so it is not lost with the duplicate (its composer refuses it and the sweep refunds)
    expect(await state(jobId)).toMatchObject({ lead_id: keep });
    expect(await mergedCount(keep, "lead")).toBeNull();
  });

  it("the trigger functions have no grants, skip locked rows and read only the entry's business", async () => {
    const fn = await asAdmin(async (q) => (await q<{ d: string }>("select pg_get_functiondef('app.merge_waiting_messages()'::regprocedure) as d")).rows[0].d);
    expect(fn).toContain("skip locked");
    expect(fn).toContain("new.organization_id");
    const grants = await asAdmin(async (q) =>
      (
        await q<{ r: string }>(
          "select grantee as r from information_schema.routine_privileges where routine_schema = 'app' and routine_name in ('merge_waiting_messages', 'merge_message_give_back') and grantee <> 'postgres'",
        )
      ).rows,
    );
    expect(grants).toEqual([]);
  });
});

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser, insertLead } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = Record<string, unknown>;
type Claimed = { id: string; lease: string };

const KEY = "test-consent-key";
const SITE = "https://mexuz.test";
const envelope = (body: string) => `ps1.1.AAAAAAAAAAAAAAAA.${body}.BBBBBBBBBBBBBBBBBBBBBB`;

/**
 * RVW-224: a `message.send` job still waiting for a lead that is converted before it goes moves to the lead's contact when the
 * channel's address is the same (021598's rule for a merge), so the message row, the customer's reply and the open counts land on
 * the contact; another address cancels a waiting job (`refused:converted`) and tells its sender; a running job with another
 * address is never touched.
 */
describe("a conversion judges the lead's waiting messages (RVW-224)", () => {
  let owner: U, member: U;
  let org: string;
  let number: string;
  let tpl: string;
  let emailTpl: string;
  let seq = (process.pid % 100000) * 1000 + 300;
  const next = () => (seq += 1);
  const phone = () => `9725${String(70000000 + next()).slice(-8)}`;
  let savedPrices: Answer[] = [];
  let hadFake: string | null = null;

  const convert = (lead: string) =>
    asUser(owner.id, async (q) => (await q<{ r: { contact_id: string } }>("select public.convert_lead($1, false) as r", [lead])).rows[0].r.contact_id);
  const enqueue = (payload: Answer) =>
    asAdmin(async (q) => (await q<{ id: string }>("select app.enqueue_job($1, 'message.send', $2::jsonb) as id", [org, JSON.stringify(payload)])).rows[0].id);
  const job = (id: string) =>
    asAdmin(async (q) => (await q<{ status: string; last_error: string | null; payload: Answer }>("select status, last_error, payload from app.jobs where id = $1", [id])).rows[0]);
  const claim = async (id: string, channels: string[]): Promise<Claimed> => {
    const rows = await asService(async (q) => (await q<{ r: Claimed[] }>("select public.claim_jobs(array['message.send'], 100, 120, $1) as r", [channels])).rows[0].r);
    const got = rows.find((r) => r.id === id);
    expect(got, "claimed").toBeDefined();
    await asAdmin((q) => q("update app.jobs set send_checked_lease = lease_id, usage_counted = true where id = $1", [id]));
    return got as Claimed;
  };
  const notices = (contact: string) =>
    asAdmin(async (q) =>
      (
        await q<{ user_id: string; title: string; body: string; entity_type: string }>(
          "select user_id, title, body, entity_type from public.notifications where organization_id = $1 and entity_id = $2 and title like '%הרשומה הומרה%' order by user_id",
          [org, contact],
        )
      ).rows,
    );

  beforeAll(async () => {
    owner = await createUser("cwm-owner");
    org = await createOrg(owner.id, "עסק המרה ושליחות");
    member = await addMember(org, owner.id, "member", "cwm-member");
    number = String(310000000000 + next());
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
      await q(
        "insert into public.org_message_settings (organization_id, email_tracking) values ($1, true) on conflict (organization_id) do update set email_tracking = true",
        [org],
      );
      emailTpl = (
        await q<{ id: string }>(
          `insert into public.message_templates (organization_id, name, channel, message_type, subject, body, is_active)
           values ($1, 'מסמך', 'email', 'requested_document', 'שלום {שם פרטי}', 'שלום {שם פרטי}', true) returning id`,
          [org],
        )
      ).rows[0].id;
    });
    const integration = await asUser(owner.id, async (q) => {
      const made = (
        await q<{ id: string }>(
          "insert into public.integrations (organization_id, provider, external_id, name, config) values ($1, 'whatsapp_cloud', $2, 'המספר', '{}') returning id",
          [org, number],
        )
      ).rows[0].id;
      await q("select public.integration_secret_set($1, $2, $3, 1)", [org, made, envelope(`VG9rZW4${org.slice(0, 4)}`)]);
      return made;
    });
    await asAdmin(async (q) => {
      await q("update public.integrations set verified_at = now() where id = $1", [integration]);
      await q("select app.whatsapp_balance_move($1, 'grant', 10000, null, null, null, null)", [org]);
    });
    tpl = await asUser(owner.id, async (q) =>
      (
        await q<{ id: string }>(
          "insert into public.whatsapp_cloud_templates (organization_id, name, language, category, body) values ($1, $2, 'he', 'utility', 'התור שלך נקבע.') returning id",
          [org, `convert_${next()}`],
        )
      ).rows[0].id,
    );
    await asUser(owner.id, (q) => q("select public.whatsapp_template_submit($1, $2)", [org, tpl]));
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

  it("a waiting card email moves to the contact: it is recorded, replied to and counted there", async () => {
    const lead = await insertLead(member.id, org, { full_name: "דנה ממתינה", email: "Dana.Wait@Cust.example", owner_id: member.id });
    const jobId = await enqueue({ channel: "email", message_type: "requested_document", template_id: emailTpl, lead_id: lead, reply_to_user_id: member.id });
    const contact = await convert(lead);
    expect((await job(jobId)).payload).toEqual({
      channel: "email",
      message_type: "requested_document",
      template_id: emailTpl,
      contact_id: contact,
      reply_to_user_id: member.id,
    });

    const c = await claim(jobId, ["email"]);
    const answer = await asService(async (q) => (await q<{ r: Answer }>("select public.email_job_compose($1, $2, $3) as r", [c.id, c.lease, SITE])).rows[0].r);
    expect(answer.to).toBe("dana.wait@cust.example");
    const local = String(answer.reply_local_part);
    const open = String((answer.tracking as { open: string }).open).split("/").pop() as string;
    await asService((q) => q("select public.finish_job($1, $2, true, null, false, true, 'fake', $3, null)", [c.id, c.lease, `cwm-${next()}`]));

    const message = await asAdmin(async (q) =>
      (await q<{ lead_id: string | null; contact_id: string | null }>("select lead_id, contact_id from public.messages where job_id = $1", [jobId])).rows[0],
    );
    expect(message).toEqual({ lead_id: null, contact_id: contact });

    const stored = await asService(async (q) =>
      (
        await q<{ r: Answer }>("select public.email_inbound('fake', $1, $2, true) as r", [
          local,
          JSON.stringify({ id: `<cwm${next()}@mail.example>`, from: { address: "dana.wait@cust.example" }, subject: "Re", text: "תודה" }),
        ])
      ).rows[0].r,
    );
    expect(stored).toMatchObject({ status: "stored" });
    const reply = await asAdmin(async (q) =>
      (await q<{ lead_id: string | null; contact_id: string | null }>("select lead_id, contact_id from public.email_messages where contact_id = $1 or lead_id = $2", [contact, lead])).rows,
    );
    expect(reply).toEqual([{ lead_id: null, contact_id: contact }]);

    expect(await asService(async (q) => (await q<{ r: Answer }>("select public.email_track($1, 'open', null) as r", [open])).rows[0].r)).toEqual({ status: "ok" });
    const token = await asAdmin(async (q) =>
      (await q<{ lead_id: string | null; contact_id: string | null }>("select lead_id, contact_id from app.email_tracking_tokens where job_id = $1", [jobId])).rows[0],
    );
    expect(token).toEqual({ lead_id: null, contact_id: contact });
    expect(await asAdmin(async (q) => (await q<{ n: number }>("select opens as n from app.email_tracking_stats where job_id = $1", [jobId])).rows[0].n)).toBe(1);
  });

  it("a waiting WhatsApp send moves with its send row and is composed for the contact", async () => {
    const tel = phone();
    const lead = await insertLead(member.id, org, { full_name: "רון וואטסאפ", phone: `+${tel}`, owner_id: member.id });
    const jobId = await asUser(member.id, async (q) =>
      (await q<{ r: Answer }>("select public.whatsapp_send($1, 'lead', $2, null, $3, $4) as r", [org, lead, tpl, []])).rows[0].r.job_id as string,
    );
    const contact = await convert(lead);
    const row = await asAdmin(async (q) =>
      (
        await q<{ payload: Answer; lead_id: string | null; contact_id: string | null }>(
          "select j.payload, s.lead_id, s.contact_id from app.jobs j join app.whatsapp_sends s on s.job_id = j.id where j.id = $1",
          [jobId],
        )
      ).rows[0],
    );
    expect(row).toMatchObject({ lead_id: null, contact_id: contact });
    expect(row.payload).toEqual({ channel: "whatsapp", contact_id: contact, message_type: "requested_document", sent_by_user_id: member.id });
    const c = await claim(jobId, ["whatsapp"]);
    expect(await asService(async (q) => (await q<{ r: Answer }>("select public.whatsapp_job_compose($1, $2) as r", [c.id, c.lease])).rows[0].r)).toMatchObject({
      to: `+${tel}`,
      kind: "template",
    });
  });

  it("another address: a waiting job is cancelled with one notice to its sender, a running one is never touched", async () => {
    await asAdmin((q) => q("select app.sms_balance_move($1, 'grant', 300, null, 300, null, null)", [org]));
    const other = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, phone) values ($1, 'אחר', $2) returning id", [org, `+${phone()}`])).rows[0].id,
    );
    const lead = await insertLead(member.id, org, { full_name: "ליד אחר", phone: `+${phone()}`, owner_id: member.id });
    const waiting = await enqueue({ channel: "sms", lead_id: lead, message_type: "requested_document", sent_by_user_id: member.id });
    const running = await enqueue({ channel: "sms", lead_id: lead, message_type: "requested_document", sent_by_user_id: member.id });
    await asAdmin((q) => q("update app.jobs set status = 'running', lease_id = gen_random_uuid(), locked_until = now() + interval '1 minute' where id = $1", [running]));

    await asAdmin((q) => q("update public.leads set converted_at = now(), converted_contact_id = $2 where id = $1", [lead, other]));
    expect(await job(waiting)).toMatchObject({ status: "refused", last_error: "refused:converted", payload: { lead_id: lead } });
    expect(await job(running)).toMatchObject({ status: "running", last_error: null, payload: { lead_id: lead } });
    expect(await notices(other)).toEqual([
      { user_id: member.id, title: "ההודעה לא נשלחה: הרשומה הומרה", body: "אפשר לשלוח שוב מהרשומה החדשה.", entity_type: "contact" },
    ]);
    const counted = await asAdmin(async (q) =>
      (await q<{ n: number }>("select pending as n from app.job_cancel_counts where organization_id = $1 and reason = 'converted'", [org])).rows[0]?.n ?? 0,
    );
    expect(counted).toBeGreaterThanOrEqual(1);

    // a running job with the same address moves (021598's rule): its record row is then written on the contact
    const tel = phone();
    const lead2 = await insertLead(member.id, org, { full_name: "ליד רץ", phone: `+${tel}`, owner_id: member.id });
    const running2 = await enqueue({ channel: "sms", lead_id: lead2, message_type: "requested_document", sent_by_user_id: member.id });
    await asAdmin((q) => q("update app.jobs set status = 'running', lease_id = gen_random_uuid(), locked_until = now() + interval '1 minute' where id = $1", [running2]));
    const contact2 = await convert(lead2);
    expect(await job(running2)).toMatchObject({ status: "running", payload: { contact_id: contact2 } });
  });

  it("a job bound to something that stays on the lead stays on the lead; a meeting reminder moves (review)", async () => {
    const lead = await insertLead(member.id, org, { full_name: "ליד קבצים", email: "files@cust.example", phone: `+${phone()}`, owner_id: member.id });
    const fake = "00000000-0000-4000-8000-0000000000aa";
    const withFiles = await enqueue({ channel: "email", message_type: "requested_document", template_id: emailTpl, lead_id: lead, reply_to_user_id: member.id, file_ids: [fake] });
    const noFiles = await enqueue({ channel: "email", message_type: "requested_document", template_id: emailTpl, lead_id: lead, reply_to_user_id: member.id });
    const signature = await enqueue({ channel: "sms", message_type: "requested_document", lead_id: lead, signature_document_id: fake });
    const meeting = await enqueue({ channel: "sms", message_type: "meeting_reminder", lead_id: lead, meeting_id: fake, event_at: new Date(Date.now() + 86400000).toISOString() });
    const contact = await convert(lead);
    expect(await job(withFiles)).toMatchObject({ status: "queued", payload: { lead_id: lead, file_ids: [fake] } });
    expect(await job(signature)).toMatchObject({ status: "queued", payload: { lead_id: lead, signature_document_id: fake } });
    expect((await job(noFiles)).payload).toMatchObject({ contact_id: contact });
    expect((await job(meeting)).payload).toMatchObject({ contact_id: contact, meeting_id: fake });
    expect(await notices(contact)).toEqual([]);
  });

  it("the trigger fires only when the conversion starts or names another contact", async () => {
    const def = await asAdmin(async (q) =>
      (await q<{ d: string }>("select pg_get_triggerdef(t.oid) as d from pg_trigger t where t.tgname = 'leads_waiting_messages_convert'")).rows[0].d,
    );
    expect(def).toContain("old.converted_at IS NULL");
    expect(def).toContain("old.converted_contact_id IS DISTINCT FROM new.converted_contact_id");
  });

  it("the trigger function has no grants and reads only the lead's business", async () => {
    const fn = await asAdmin(async (q) => (await q<{ d: string }>("select pg_get_functiondef('app.convert_waiting_messages()'::regprocedure) as d")).rows[0].d);
    expect(fn).toContain("skip locked");
    expect(fn).toContain("new.organization_id");
    const grants = await asAdmin(async (q) =>
      (
        await q<{ r: string }>(
          "select grantee as r from information_schema.routine_privileges where routine_schema = 'app' and routine_name = 'convert_waiting_messages' and grantee <> 'postgres'",
        )
      ).rows,
    );
    expect(grants).toEqual([]);
  });
});

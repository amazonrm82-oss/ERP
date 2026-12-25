import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser, pgError, type Query } from "./helpers";

type U = { id: string; email: string };
type Answer = Record<string, unknown>;
type Claimed = { id: string; lease: string };

const KEY = "test-consent-key";
const envelope = (body: string) => `ps1.1.AAAAAAAAAAAAAAAA.${body}.BBBBBBBBBBBBBBBBBBBBBB`;

/**
 * (821) א: automatic WhatsApp through the business's Meta-approved Cloud templates. A utility template with 3 variables marked
 * `automatic_kind` carries CAL-12's meeting messages and COL-07's collection reminder to a customer who PREFERS WhatsApp (else
 * SMS and email as before); an automation step send_whatsapp names any approved utility or marketing template (at most 3
 * variables). Every automatic send row has no sender and is judged by the composer as its own sender, then charged to the
 * wallet. The service-only rule of payment rules is judged at send time, also through the run's chain (backlog 19).
 */
describe("automatic WhatsApp through approved Cloud templates ((821) א)", () => {
  let owner: U, admin: U, member: U, rep: U, outsider: U;
  let org: string, otherOrg: string;
  let zone: string;
  let seq = (process.pid % 100000) * 1000 + 300;
  const next = () => (seq += 1);
  let savedPrices: Answer[] = [];
  let hadFake: string | null = null;
  const FEATURES = { whatsapp_inbox: true, meeting_reminders: true, documents: true, payments: true, balances: true, collection: true, sms: false, payment_links: true };

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const phone = () => `05${String(30000000 + next()).slice(-8)}`;
  const contact = (fields: { first?: string; preferred?: string | null; locale?: string | null } = {}) =>
    asAdmin(async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.contacts (organization_id, first_name, owner_id, phone, preferred_channel, preferred_locale) values ($1, $2, $3, $4, $5, $6) returning id",
          [org, fields.first ?? "דנה", rep.id, phone(), fields.preferred === undefined ? "whatsapp" : fields.preferred, fields.locale ?? null],
        )
      ).id,
    );
  const template = (fields: { name: string; body: string; category?: string; language?: string }) =>
    asUser(owner.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.whatsapp_cloud_templates (organization_id, name, language, category, body) values ($1, $2, $3, $4, $5) returning id",
          [org, fields.name, fields.language ?? "he", fields.category ?? "utility", fields.body],
        )
      ).id,
    );
  const mark = (who: U, id: string, kind: string | null) =>
    asUser(who.id, async (q) => (await q("update public.whatsapp_cloud_templates set automatic_kind = $2 where id = $1", [id, kind])).rowCount);
  const submit = (id: string) => asUser(owner.id, async (q) => (await one<{ r: Answer }>(q, "select public.whatsapp_template_submit($1, $2) as r", [org, id])).r);
  const sendOf = (jobId: string) =>
    asAdmin(async (q) =>
      (
        await one<{ s: Answer | null }>(
          q,
          `select (select jsonb_build_object('automatic', s.automatic, 'notice_kind', s.notice_kind, 'sent_by', s.sent_by, 'category', s.category,
                                             'template_id', s.template_id, 'variables', s.variables, 'lead_id', s.lead_id, 'contact_id', s.contact_id)
                     from app.whatsapp_sends s where s.job_id = $1) as s`,
          [jobId],
        )
      ).s,
    );
  const claim = async (jobId: string): Promise<Claimed> => {
    await asAdmin((q) => q("update app.jobs set next_run_at = now() - interval '1 second' where id = $1", [jobId]));
    const rows = await asService(async (q) => (await one<{ r: Claimed[] }>(q, "select public.claim_jobs(array['message.send'], 100, 120, array['whatsapp']) as r")).r);
    const job = rows.find((r) => r.id === jobId);
    expect(job, "claimed").toBeDefined();
    await asAdmin((q) => q("update app.jobs set send_checked_lease = lease_id, usage_counted = true where id = $1", [jobId]));
    return job as Claimed;
  };
  const compose = (job: Claimed) => asService(async (q) => (await one<{ r: Answer }>(q, "select public.whatsapp_job_compose($1, $2) as r", [job.id, job.lease])).r);
  const finish = (jobId: string) => asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null, finished_at = now() where id = $1", [jobId]));

  let meetingTpl: string;
  let collectionTpl: string;
  let utilityTpl: string;
  let marketingTpl: string;

  beforeAll(async () => {
    owner = await createUser("waauto-owner");
    org = await createOrg(owner.id, "קליניקה אוטומטית");
    admin = await addMember(org, owner.id, "admin", "waauto-admin");
    member = await addMember(org, owner.id, "member", "waauto-member");
    rep = await addMember(org, owner.id, "member", "waauto-rep");
    outsider = await createUser("waauto-outsider");
    otherOrg = await createOrg(outsider.id, "עסק זר אוטומטי");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(FEATURES)]));
    zone = await asAdmin(async (q) =>
      (
        await one<{ z: string }>(
          q,
          `select z from unnest(array['Asia/Jerusalem', 'Asia/Tokyo', 'Pacific/Kiritimati', 'America/New_York', 'America/Los_Angeles', 'Europe/London', 'Asia/Kolkata', 'Pacific/Honolulu']) z
            where extract(hour from now() at time zone z) between 9 and 21 limit 1`,
        )
      ).z,
    );
    await asAdmin((q) => q("update public.organizations set timezone = $2 where id = $1", [org, zone]));
    // no rest days: the day-to-day schedule (COL-04's own tests cover rest days)
    await asUser(owner.id, (q) =>
      q(
        `insert into public.org_calendar_settings (organization_id, rest_weekdays, holidays_rest, holiday_eves_rest, rest_occasions)
         values ($1, '{}', false, false, '{}')
         on conflict (organization_id) do update set rest_weekdays = '{}', holidays_rest = false, holiday_eves_rest = false, rest_occasions = '{}'`,
        [org],
      ),
    );
    const conn = await asUser(owner.id, async (q) => {
      const made = (
        await one<{ id: string }>(
          q,
          "insert into public.integrations (organization_id, provider, external_id, name, config) values ($1, 'whatsapp_cloud', $2, 'המספר', '{}') returning id",
          [org, String(310000000000 + next())],
        )
      ).id;
      await q("select public.integration_secret_set($1, $2, $3, 1)", [org, made, envelope(`VG9rZW4${org.slice(0, 4)}`)]);
      return made;
    });
    await asAdmin(async (q) => {
      await q("update public.integrations set verified_at = now() where id = $1", [conn]);
      savedPrices = (await q<Answer>("select category, meta_cost_agorot, price_agorot from app.whatsapp_prices")).rows;
      hadFake = (await q<{ v: string }>("select value as v from app.settings where key = 'whatsapp_templates_fake'")).rows[0]?.v ?? null;
      await q("insert into app.settings (key, value) values ('whatsapp_templates_fake', 'on') on conflict (key) do update set value = excluded.value");
      await q("insert into app.settings (key, value) values ('consent_hash_key', $1) on conflict (key) do update set value = excluded.value", [KEY]);
      await q(
        `insert into app.whatsapp_prices (category, meta_cost_agorot, price_agorot) values ('utility', 20, 20), ('marketing', 40, 40)
         on conflict (category) do update set price_agorot = excluded.price_agorot`,
      );
      await q("select app.whatsapp_balance_move($1, 'grant', 5000, null, null, null, null)", [org]);
    });
    // a worker with a WhatsApp provider asked for the channel (claim_jobs stamps it)
    await asService((q) => q("select public.claim_jobs(array['message.send'], 1, 120, array['whatsapp'])"));
    // sending hours: every hour of every day, so a template is never held for the window in this file
    await asUser(owner.id, async (q) => {
      const v = [org, true];
      const updated = await q("update public.org_message_settings set meeting_confirm = $2, window_from = '00:00', window_until = '23:59', skip_rest_days = false where organization_id = $1", v);
      if (updated.rowCount === 0) {
        await q("insert into public.org_message_settings (organization_id, meeting_confirm, window_from, window_until, skip_rest_days) values ($1, $2, '00:00', '23:59', false)", v);
      }
    });
  });
  afterAll(async () => {
    await asAdmin(async (q) => {
      await q("update app.jobs set status = 'done', lease_id = null, locked_until = null where organization_id = any($1) and status in ('queued', 'failed', 'running')", [[org, otherOrg]]);
      await q("delete from app.whatsapp_prices");
      for (const p of savedPrices) {
        await q("insert into app.whatsapp_prices (category, meta_cost_agorot, price_agorot) values ($1, $2, $3)", [p.category, p.meta_cost_agorot, p.price_agorot]);
      }
      if (hadFake === null) await q("delete from app.settings where key = 'whatsapp_templates_fake'");
      else await q("update app.settings set value = $1 where key = 'whatsapp_templates_fake'", [hadFake]);
    });
    await closePool();
  });

  it("the automatic mark: owners and admins, a utility template with 3 variables, never with the punch card mark, one per kind and language", async () => {
    meetingTpl = await template({ name: "meeting_confirm_auto", body: "שלום {{1}}, הפגישה נקבעה ל-{{2}} בשעה {{3}}." });
    const two = await template({ name: "meeting_two", body: "שלום {{1}}, {{2}}." });
    const promo = await template({ name: "meeting_promo", category: "marketing", body: 'פרסומת: שלום {{1}} {{2}} {{3}}. להסרה השיבו "הסר"' });
    expect(await mark(member, meetingTpl, "meeting_confirm")).toBe(0);
    expect(await mark(outsider, meetingTpl, "meeting_confirm")).toBe(0);
    expect(await pgError(mark(owner, two, "meeting_confirm"))).toMatchObject({ hint: "whatsapp_template:automatic" });
    expect(await pgError(mark(owner, promo, "meeting_confirm"))).toMatchObject({ hint: "whatsapp_template:automatic" });
    expect((await pgError(mark(owner, meetingTpl, "sometimes"))).code).toBe("23514");
    expect(await mark(admin, meetingTpl, "meeting_confirm")).toBe(1);
    // never both marks
    expect(
      await pgError(asUser(owner.id, (q) => q("update public.whatsapp_cloud_templates set punch_card_kind = 'low' where id = $1", [meetingTpl]))),
    ).toMatchObject({ hint: "whatsapp_template:automatic" });
    const again = await template({ name: "meeting_confirm_again", body: "היי {{1}}, {{2}} {{3}}." });
    expect((await pgError(mark(owner, again, "meeting_confirm"))).code).toBe("23505");
    // a marked draft keeps its shape
    expect(
      await pgError(asUser(owner.id, (q) => q("update public.whatsapp_cloud_templates set body = 'שלום {{1}}, {{2}}' where id = $1", [meetingTpl]))),
    ).toMatchObject({ hint: "whatsapp_template:automatic" });
    expect(await asUser(member.id, async (q) => (await one<{ k: string }>(q, "select automatic_kind as k from public.whatsapp_cloud_templates where id = $1", [meetingTpl])).k)).toBe(
      "meeting_confirm",
    );
    for (const id of [two, promo, again]) await asUser(owner.id, (q) => q("delete from public.whatsapp_cloud_templates where id = $1", [id]));
  });

  const meeting = async (contactId: string, minutes = 180) => {
    await asAdmin((q) => q("update app.meeting_confirm_buckets set day = date '2000-01-01' where organization_id = $1", [org]));
    return     asUser(owner.id, async (q) => {
      return (
        await one<{ id: string }>(
          q,
          `insert into public.meetings (organization_id, title, starts_at, ends_at, contact_id, reminder_minutes)
           values ($1, 'פגישה', now() + make_interval(mins => $2), now() + make_interval(mins => $2 + 60), $3, 15) returning id`,
          [org, minutes, contactId],
        )
      ).id;
    });
  };
  const meetingJob = (meetingId: string) =>
    asAdmin(async (q) => (await one<{ id: string; payload: Answer }>(q, "select id, payload from app.jobs where payload ->> 'meeting_id' = $1 order by created_at desc, id desc limit 1", [meetingId])));

  it("CAL-12: an unapproved template, or a customer who does not prefer WhatsApp, keeps the SMS and email choice", async () => {
    const dana = await contact();
    const m = await meeting(dana);
    expect((await meetingJob(m))?.payload.channel ?? null).not.toBe("whatsapp");
    expect(await submit(meetingTpl)).toMatchObject({ status: "approved" });
    const ron = await contact({ first: "רון", preferred: "sms" });
    const m2 = await meeting(ron);
    expect((await meetingJob(m2))?.payload.channel ?? null).not.toBe("whatsapp");
  });

  it("CAL-12: an approved marked template goes to a customer who prefers WhatsApp; composed and charged; a mark taken off refuses", async () => {
    const noa = await contact({ first: "נועה" });
    const m = await meeting(noa);
    const job = await meetingJob(m);
    expect(job.payload).toMatchObject({ channel: "whatsapp", message_type: "meeting_reminder", meeting_id: m, contact_id: noa });
    expect(job.payload).not.toHaveProperty("template_id");
    const send = await sendOf(job.id);
    expect(send).toMatchObject({ automatic: "meeting", notice_kind: "meeting_confirm", sent_by: null, category: "utility", template_id: meetingTpl });
    expect((send?.variables as string[])[0]).toBe("נועה");
    const answer = await compose(await claim(job.id));
    expect(answer).toMatchObject({ kind: "template", template_name: "meeting_confirm_auto" });
    expect((answer.variables as string[]).length).toBe(3);
    expect((answer.variables as string[])[2]).toMatch(/^[0-9]{2}:[0-9]{2}$/);
    await finish(job.id);

    const tal = await contact({ first: "טל" });
    const m2 = await meeting(tal);
    const job2 = await meetingJob(m2);
    expect(job2.payload.channel).toBe("whatsapp");
    await mark(owner, meetingTpl, null);
    expect(await compose(await claim(job2.id))).toEqual({ refused: "template_changed" });
    await finish(job2.id);
    await mark(owner, meetingTpl, "meeting_confirm");
  });

  it("COL-07: the collection reminder goes on WhatsApp to a contact who prefers it, judged again at send time", async () => {
    collectionTpl = await template({ name: "collection_auto", body: "שלום {{1}}, {{2}} פתוח: {{3}}." });
    expect(await mark(owner, collectionTpl, "collection_reminder")).toBe(1);
    expect(await submit(collectionTpl)).toMatchObject({ status: "approved" });
    await asUser(owner.id, async (q) => {
      const done = await q("update public.org_document_settings set collection_customer_reminder = true where organization_id = $1 returning id", [org]);
      if (done.rowCount === 0) await q("insert into public.org_document_settings (organization_id, collection_customer_reminder) values ($1, true)", [org]);
    });
    const gil = await contact({ first: "גיל" });
    const doc = await asUser(owner.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          `insert into public.accounting_documents (organization_id, contact_id, doc_type, number, doc_date, amount_agorot)
           values ($1, $2, 'tax_invoice', $3, current_date - 40, 1000) returning id`,
          [org, gil, `WA-${next()}`],
        )
      ).id,
    );
    await asAdmin((q) => q("update public.accounting_documents set due_date = (now() at time zone $2)::date where id = $1", [doc, zone]));
    await asAdmin(async (q) => {
      const before = (await one<{ t: string | null }>(q, "select last_claimed_at::text as t from app.job_kind_seen where kind = 'message.send'")).t;
      await q("update app.job_kind_seen set last_claimed_at = now() where kind = 'message.send'");
      await q("select app.send_collection_reminders($1::uuid[])", [[org]]);
      await q("update app.job_kind_seen set last_claimed_at = $1::timestamptz where kind = 'message.send'", [before]);
    });
    const stage = await asAdmin(async (q) =>
      (await q<Answer>("select offset_days, customer_outcome, task_id is not null as task from app.collection_reminders_sent where document_id = $1", [doc])).rows,
    );
    expect(stage).toEqual([{ offset_days: 0, customer_outcome: "queued", task: false }]);
    const job = await asAdmin(async (q) => one<{ id: string; payload: Answer }>(q, "select id, payload from app.jobs where payload ->> 'collection_document_id' = $1", [doc]));
    expect(job.payload).toMatchObject({ channel: "whatsapp", message_type: "collection", contact_id: gil });
    expect(await sendOf(job.id)).toMatchObject({ automatic: "collection", notice_kind: "collection_reminder", template_id: collectionTpl, category: "utility" });
    const answer = await compose(await claim(job.id));
    expect(answer).toMatchObject({ kind: "template", template_name: "collection_auto" });
    expect((answer.variables as string[])[0]).toBe("גיל");
    await finish(job.id);
  });

  const rule = (fields: { trigger?: string; templateId: string; entity?: string }) =>
    asAdmin(async (q) =>
      (
        await one<{ id: string }>(
          q,
          `insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, actions, is_active, created_by)
           values ($1, $2, $3, $4, '{}', $5, true, $6) returning id`,
          [org, `rule-${next()}`, fields.entity ?? "contact", fields.trigger ?? "manual", JSON.stringify([{ type: "send_whatsapp", template_id: fields.templateId }]), owner.id],
        )
      ).id,
    );
  const step = (ruleId: string, contactId: string, templateId: string, chain?: string[]) =>
    asAdmin(async (q) => {
      if (chain) await q("select set_config('app.automation_chain', $1, true)", [JSON.stringify(chain)]);
      return (
        await one<{ w: string | null }>(q, "select app.automation_send_whatsapp(a, 'contact', $2, $3) as w from public.automations a where a.id = $1", [ruleId, contactId, templateId])
      ).w;
    });
  const stepJob = (ruleId: string, contactId: string) =>
    asAdmin(async (q) =>
      one<{ id: string; payload: Answer }>(
        q,
        "select id, payload from app.jobs where payload ->> 'automation_id' = $1 and payload ->> 'contact_id' = $2 order by created_at desc limit 1",
        [ruleId, contactId],
      ),
    );

  it("the automation step: an approved utility or marketing template, at most 3 values, once per rule, record and day", async () => {
    utilityTpl = await template({ name: "auto_utility", body: "שלום {{1}}, כאן {{2}}. {{3}} יחזור אליך." });
    marketingTpl = await template({ name: "auto_promo", category: "marketing", body: 'פרסומת: שלום {{1}}, מבצע ב-{{2}}. להסרה השיבו "הסר"' });
    const r = await rule({ templateId: utilityTpl });
    const ori = await contact({ first: "אורי" });
    // not approved yet: the step fails (AUT-06 retries)
    expect((await pgError(step(r, ori, utilityTpl))).message).toContain("not approved");
    expect(await submit(utilityTpl)).toMatchObject({ status: "approved" });
    expect(await step(r, ori, utilityTpl)).toBeNull();
    const job = await stepJob(r, ori);
    expect(job.payload).toMatchObject({ channel: "whatsapp", message_type: "requested_document", automation_id: r });
    expect(await sendOf(job.id)).toMatchObject({ automatic: "automation", notice_kind: null, sent_by: null, category: "utility", variables: ["אורי", "קליניקה אוטומטית", expect.any(String)] });
    expect(await step(r, ori, utilityTpl)).toBe("a WhatsApp was already sent today by this rule");
    // a system template is never a rule's
    expect((await pgError(step(r, await contact(), collectionTpl))).message).toContain("the system sends this template itself");
    const answer = await compose(await claim(job.id));
    expect(answer).toMatchObject({ kind: "template", template_name: "auto_utility" });
    await finish(job.id);

    // the rule removed after the queue: refused at send time
    const r2 = await rule({ templateId: utilityTpl });
    const yael = await contact({ first: "יעל" });
    expect(await step(r2, yael, utilityTpl)).toBeNull();
    const job2 = await stepJob(r2, yael);
    await asAdmin((q) => q("delete from public.automations where id = $1", [r2]));
    expect(await compose(await claim(job2.id))).toEqual({ refused: "automation_gone" });
    await finish(job2.id);
  });

  it("the service-only rule: a payment rule, and a rule its chain started, send utility only (backlog 19)", async () => {
    expect(await submit(marketingTpl)).toMatchObject({ status: "approved" });
    const payment = await rule({ trigger: "payment_link_failed", templateId: utilityTpl });
    const plain = await rule({ templateId: marketingTpl });
    const c1 = await contact({ first: "שי" });
    // own trigger
    expect(await step(payment, c1, marketingTpl)).toBe("a payment link rule sends a service template only");
    // the chain: the payment rule started this run
    expect(await step(plain, c1, marketingTpl, [payment, plain])).toBe("a rule started by a payment rule sends a service template only");
    expect(
      await asAdmin(async (q) => {
        await q("select set_config('app.automation_chain', $1, true)", [JSON.stringify([payment, plain])]);
        return (await one<{ r: string }>(q, "select app.automation_service_only_reason(a) as r from public.automations a where a.id = $1", [plain])).r;
      }),
    ).toBe("chain");
    // a rule of another business in the setting never counts
    const foreign = await asAdmin(async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, actions, is_active) values ($1, 'זר', 'contact', 'payment_link_failed', '{}', '[{\"type\":\"create_note\",\"body\":\"x\"}]', true) returning id",
          [otherOrg],
        )
      ).id,
    );
    expect(await step(plain, c1, marketingTpl, [foreign, plain])).toBeNull();
    // a payment rule's utility template goes
    const c2 = await contact({ first: "עדי" });
    expect(await step(payment, c2, utilityTpl, [payment])).toBeNull();
    await asAdmin((q) => q("update app.jobs set status = 'done' where organization_id = $1 and payload ? 'automation_id' and status = 'queued'", [org]));
  });

  it("saving a rule: the plan, a system or authentication template, and a payment rule's marketing template are refused", async () => {
    const save = (trigger: string, templateId: string) =>
      asUser(owner.id, (q) =>
        q(
          "insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, actions) values ($1, $2, 'contact', $3, '{}', $4)",
          [org, `save-${next()}`, trigger, JSON.stringify([{ type: "send_whatsapp", template_id: templateId }])],
        ),
      );
    expect(await pgError(save("payment_link_failed", marketingTpl))).toMatchObject({ hint: "automation:whatsapp_service" });
    expect(await pgError(save("manual", meetingTpl))).toMatchObject({ hint: "automation:whatsapp_template" });
    await save("manual", marketingTpl);
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ ...FEATURES, whatsapp_inbox: false })]));
    expect(await pgError(save("manual", utilityTpl))).toMatchObject({ hint: "feature:whatsapp_inbox" });
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(FEATURES)]));
  });

  it("the new functions are the server's", async () => {
    for (const fn of [
      "app.whatsapp_automatic_ready(uuid, text, boolean)",
      "app.whatsapp_customer_first(uuid, uuid, uuid)",
      "app.whatsapp_meeting_values(uuid, uuid, uuid, uuid, text)",
      "app.whatsapp_collection_values(uuid, uuid, uuid, text)",
      "app.whatsapp_automation_values(uuid, uuid, uuid, uuid, integer)",
      "app.whatsapp_automatic_template(uuid, uuid, uuid, text)",
      "app.whatsapp_automatic_enqueue(uuid, uuid, uuid, uuid, text, text, uuid, text, text[], jsonb)",
      "app.meeting_customer_choice(uuid, uuid, uuid, text, uuid)",
      "app.automation_service_only_reason(public.automations)",
      "app.automation_service_only_warning(text)",
      "app.automation_send_whatsapp(public.automations, text, uuid, uuid)",
      "app.automations_whatsapp_step_check()",
    ]) {
      const g = await asAdmin(async (q) =>
        one<{ a: boolean; s: boolean }>(
          q,
          "select has_function_privilege('authenticated', $1, 'execute') as a, has_function_privilege('service_role', $1, 'execute') as s",
          [fn],
        ),
      );
      expect(g, fn).toEqual({ a: false, s: false });
    }
  });
});

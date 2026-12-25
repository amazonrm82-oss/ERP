import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser, pgError, type Query } from "./helpers";

type U = { id: string; email: string };
type Answer = Record<string, unknown>;
type Claimed = { id: string; lease: string };

const KEY = "test-consent-key";
const envelope = (body: string) => `ps1.1.AAAAAAAAAAAAAAAA.${body}.BBBBBBBBBBBBBBBBBBBBBB`;

/**
 * The owner's answers (881)-(884) ב of 25 December 2026 on the automatic WhatsApp of 021637: a utility step may be a
 * collection message (a payment recorder saves it; the keys judged at save, run and send), each template variable maps to a
 * field of a closed list (judged at save, filled again by the composer), the service-only rule is decided when the run starts
 * and kept on the run, and a meeting template may carry one URL button with the customer's CAL-10b change or cancel link.
 */
describe("automatic WhatsApp: the owner's answers (881)-(884) ב", () => {
  let owner: U, member: U, rep: U, outsider: U;
  let org: string, otherOrg: string;
  let zone: string;
  let seq = (process.pid % 100000) * 1000 + 700;
  const next = () => (seq += 1);
  let savedPrices: Answer[] = [];
  let hadFake: string | null = null;
  const FEATURES = { whatsapp_inbox: true, meeting_reminders: true, documents: true, payments: true, balances: true, collection: true, sms: false, payment_links: true, automation_flows: true };

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const phone = () => `05${String(30000000 + next()).slice(-8)}`;
  const contact = (fields: { first?: string; preferred?: string | null } = {}) =>
    asAdmin(async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.contacts (organization_id, first_name, last_name, owner_id, phone, preferred_channel) values ($1, $2, 'כהן', $3, $4, $5) returning id",
          [org, fields.first ?? "דנה", rep.id, phone(), fields.preferred === undefined ? "whatsapp" : fields.preferred],
        )
      ).id,
    );
  const template = (fields: { name: string; body: string; category?: string; button?: string | null }) =>
    asUser(owner.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          `insert into public.whatsapp_cloud_templates (organization_id, name, language, category, body, meeting_link_button, button_text)
           values ($1, $2, 'he', $3, $4, $5, $6) returning id`,
          [org, fields.name, fields.category ?? "utility", fields.body, fields.button != null, fields.button ?? null],
        )
      ).id,
    );
  const submit = (id: string) => asUser(owner.id, async (q) => (await one<{ r: Answer }>(q, "select public.whatsapp_template_submit($1, $2) as r", [org, id])).r);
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
  const sendOf = (jobId: string) =>
    asAdmin(async (q) =>
      (
        await one<{ s: Answer | null }>(
          q,
          "select (select jsonb_build_object('variables', s.variables, 'variable_fields', s.variable_fields, 'charged', s.charged_at is not null, 'refunded', s.refunded_at is not null) from app.whatsapp_sends s where s.job_id = $1) as s",
          [jobId],
        )
      ).s,
    );
  const features = (over: Record<string, boolean>) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ ...FEATURES, ...over })]));
  const steps = (s: Answer[]) => JSON.stringify(s);
  const saveRule = (who: U, actions: Answer[], fields: { trigger?: string; entity?: string } = {}) =>
    asUser(who.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          `insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, actions, is_active)
           values ($1, $2, $3, $4, '{}', $5, true) returning id`,
          [org, `rule-${next()}`, fields.entity ?? "contact", fields.trigger ?? "manual", steps(actions)],
        )
      ).id,
    );
  const adminRule = (actions: Answer[], trigger = "manual") =>
    asAdmin(async (q) =>
      (
        await one<{ id: string }>(
          q,
          `insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, actions, is_active, created_by)
           values ($1, $2, 'contact', $3, '{}', $4, true, $5) returning id`,
          [org, `rule-${next()}`, trigger, steps(actions), owner.id],
        )
      ).id,
    );
  const runStep = (ruleId: string, contactId: string, stepJson: Answer, opts: { run?: string; presser?: string } = {}) =>
    asAdmin(async (q) => {
      if (opts.run) await q("select set_config('app.automation_run_id', $1, true)", [opts.run]);
      if (opts.presser) await q("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: opts.presser, role: "authenticated" })]);
      return (
        await one<{ w: string | null }>(
          q,
          "select app.automation_send_whatsapp_step(a, 'contact', $2, $3::jsonb) as w from public.automations a where a.id = $1",
          [ruleId, contactId, JSON.stringify(stepJson)],
        )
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

  const debt = (contactId: string) =>
    asUser(owner.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          `insert into public.accounting_documents (organization_id, contact_id, doc_type, number, doc_date, amount_agorot)
           values ($1, $2, 'tax_invoice', $3, current_date - 10, 1000) returning id`,
          [org, contactId, `WAA-${next()}`],
        )
      ).id,
    );
  const notSentLines = (contactId: string) =>
    asAdmin(async (q) =>
      (
        await q<{ created_by: string | null; metadata: Answer }>(
          "select created_by, metadata from public.activities where contact_id = $1 and type = 'system' and metadata ->> 'kind' = 'whatsapp_not_sent'",
          [contactId],
        )
      ).rows,
    );

  let utilityTpl: string;
  let marketingTpl: string;

  beforeAll(async () => {
    owner = await createUser("waans-owner");
    org = await createOrg(owner.id, "סטודיו תשובות");
    member = await addMember(org, owner.id, "member", "waans-member");
    rep = await addMember(org, owner.id, "member", "waans-rep");
    outsider = await createUser("waans-outsider");
    otherOrg = await createOrg(outsider.id, "עסק זר תשובות");
    await features({});
    zone = await asAdmin(async (q) =>
      (
        await one<{ z: string }>(
          q,
          `select z from unnest(array['Asia/Jerusalem', 'Asia/Tokyo', 'Pacific/Kiritimati', 'America/New_York', 'America/Los_Angeles', 'Europe/London', 'Asia/Kolkata', 'Pacific/Honolulu']) z
            where extract(hour from now() at time zone z) between 9 and 21 limit 1`,
        )
      ).z,
    );
    await asAdmin((q) => q("update public.organizations set timezone = $2, phone = '03-5551234' where id = $1", [org, zone]));
    const conn = await asUser(owner.id, async (q) => {
      const made = (
        await one<{ id: string }>(
          q,
          "insert into public.integrations (organization_id, provider, external_id, name, config) values ($1, 'whatsapp_cloud', $2, 'המספר', '{}') returning id",
          [org, String(320000000000 + next())],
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
    await asService((q) => q("select public.claim_jobs(array['message.send'], 1, 120, array['whatsapp'])"));
    await asUser(owner.id, async (q) => {
      const v = [org, true];
      const updated = await q("update public.org_message_settings set meeting_confirm = $2, window_from = '00:00', window_until = '23:59', skip_rest_days = false where organization_id = $1", v);
      if (updated.rowCount === 0) {
        await q("insert into public.org_message_settings (organization_id, meeting_confirm, window_from, window_until, skip_rest_days) values ($1, $2, '00:00', '23:59', false)", v);
      }
    });
    utilityTpl = await template({ name: "answers_utility", body: "שלום {{1}}, מ-{{2}}: {{3}}." });
    marketingTpl = await template({ name: "answers_promo", category: "marketing", body: 'פרסומת: שלום {{1}}. להסרה השיבו "הסר"' });
    expect(await submit(utilityTpl)).toMatchObject({ status: "approved" });
    expect(await submit(marketingTpl)).toMatchObject({ status: "approved" });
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

  it("(881) ב: a collection step is saved only by a payment recorder, on a utility template, with the keys collection needs", async () => {
    // the member manages automations (PRM-01) but does not record payments
    await asUser(owner.id, (q) => q("select public.set_member_permissions($1, $2, '{manage_automations}')", [org, member.id]));
    const collection = { type: "send_whatsapp", template_id: utilityTpl, message_type: "collection" };
    expect(await pgError(saveRule(member, [collection]))).toMatchObject({ hint: "automation:whatsapp_collection" });
    // a service step without collection is the member's to save
    const plain = await saveRule(member, [{ type: "send_whatsapp", template_id: utilityTpl, message_type: "requested_document" }]);
    expect(plain).toBeTruthy();
    expect(await pgError(saveRule(owner, [{ type: "send_whatsapp", template_id: marketingTpl, message_type: "collection" }]))).toMatchObject({
      hint: "automation:whatsapp_template",
    });
    expect(await pgError(saveRule(owner, [{ type: "send_whatsapp", template_id: utilityTpl, message_type: "review_request" }]))).toMatchObject({
      hint: "automation:whatsapp_template",
    });
    await features({ collection: false });
    expect(await pgError(saveRule(owner, [collection]))).toMatchObject({ hint: "feature:collection" });
    await features({});
    const saved = await saveRule(owner, [collection]);
    // the member may change something else on the rule that holds it (the step is not new)
    expect(
      await asUser(member.id, async (q) => (await q("update public.automations set name = 'שם חדש', actions = actions where id = $1", [saved])).rowCount),
    ).toBe(1);

    // the run: payload type collection, composed as a service message; the keys again at send time
    const gil = await contact({ first: "גיל" });
    await debt(gil);
    expect(await runStep(saved, gil, collection)).toBeNull();
    const job = await stepJob(saved, gil);
    expect(job.payload).toMatchObject({ channel: "whatsapp", message_type: "collection", automation_id: saved });
    await features({ collection: false });
    expect(await compose(await claim(job.id))).toEqual({ refused: "feature_off" });
    await finish(job.id);
    await features({});
    // a button press by someone who does not record payments: refused at run time
    const ron = await contact({ first: "רון" });
    expect((await pgError(runStep(saved, ron, collection, { presser: member.id }))).message).toContain("payments right");
    expect((await pgError(runStep(saved, ron, { ...collection, template_id: marketingTpl }))).message).toContain("message type is not valid");
  });

  it("(896) ב: a collection step goes only while the customer has an open debt, judged at queue and at send time", async () => {
    const collection = { type: "send_whatsapp", template_id: utilityTpl, message_type: "collection" };
    const r = await adminRule([collection]);
    // no debt: nothing queued, a step warning, one system line on the record (no author)
    const noa = await contact({ first: "נועה" });
    expect(await runStep(r, noa, collection)).toBe("the customer has no open debt");
    expect(await asAdmin(async (q) => (await q("select 1 from app.jobs where payload ->> 'automation_id' = $1 and payload ->> 'contact_id' = $2", [r, noa])).rowCount)).toBe(0);
    expect(await notSentLines(noa)).toEqual([{ created_by: null, metadata: { kind: "whatsapp_not_sent", code: "no_open_debt", automation_id: r } }]);
    // no person writes, changes or removes the line
    const line = await asAdmin(async (q) =>
      one<{ id: string }>(q, "select id from public.activities where contact_id = $1 and metadata ->> 'kind' = 'whatsapp_not_sent'", [noa]),
    );
    expect(await pgError(asUser(owner.id, (q) => q("delete from public.activities where id = $1", [line.id])))).toMatchObject({
      hint: "activity:whatsapp_not_sent",
    });

    // an open debt: queued; paid (the document cancelled) before the send: refused no_open_debt with the line
    const dan = await contact({ first: "דן" });
    const doc = await debt(dan);
    expect(await runStep(r, dan, collection)).toBeNull();
    const job = await stepJob(r, dan);
    await asUser(owner.id, (q) => q("update public.accounting_documents set status = 'cancelled', cancel_reason = 'שולם' where id = $1", [doc]));
    expect(await compose(await claim(job.id))).toEqual({ refused: "no_open_debt" });
    expect(await sendOf(job.id)).toMatchObject({ charged: false });
    expect((await notSentLines(dan)).length).toBe(1);
    await finish(job.id);

    // still owed at send time: sent
    const tom = await contact({ first: "תום" });
    await debt(tom);
    expect(await runStep(r, tom, collection)).toBeNull();
    const sent = await compose(await claim((await stepJob(r, tom)).id));
    expect(sent).toMatchObject({ kind: "template", template_name: "answers_utility" });
    expect(await notSentLines(tom)).toEqual([]);
    await finish((await stepJob(r, tom)).id);
  });

  it("(882) ב: a field of the closed list per variable, judged at save, kept on the send row and filled again at send time", async () => {
    const bad = [
      { type: "send_whatsapp", template_id: utilityTpl, fields: ["first_name", "today"] },
      { type: "send_whatsapp", template_id: utilityTpl, fields: ["first_name", "today", "phone"] },
      { type: "send_whatsapp", template_id: utilityTpl, fields: ["first_name", "today", "deal_name"] },
      { type: "send_whatsapp", template_id: utilityTpl, fields: "first_name" },
    ];
    for (const s of bad) expect(await pgError(saveRule(owner, [s])), JSON.stringify(s)).toMatchObject({ hint: "automation:whatsapp_fields" });
    // the deal's name on a deal rule
    expect(await saveRule(owner, [{ type: "send_whatsapp", template_id: utilityTpl, fields: ["first_name", "deal_name", "today"] }], { entity: "deal" })).toBeTruthy();

    const stepJson = { type: "send_whatsapp", template_id: utilityTpl, fields: ["full_name", "business_phone", "today"] };
    const r = await saveRule(owner, [stepJson]);
    const maya = await contact({ first: "מאיה" });
    expect(await runStep(r, maya, stepJson)).toBeNull();
    const job = await stepJob(r, maya);
    const send = await sendOf(job.id);
    expect(send).toMatchObject({ variable_fields: ["full_name", "business_phone", "today"] });
    expect((send?.variables as string[]).slice(0, 2)).toEqual(["מאיה כהן", "03-5551234"]);
    // filled again now: the business's phone changed after the queue
    await asAdmin((q) => q("update public.organizations set phone = '03-5559999' where id = $1", [org]));
    const answer = await compose(await claim(job.id));
    expect(answer).toMatchObject({ kind: "template", template_name: "answers_utility" });
    expect((answer.variables as string[]).slice(0, 2)).toEqual(["מאיה כהן", "03-5559999"]);
    await finish(job.id);
    // a step without fields keeps 021637's fixed order
    const plain = await adminRule([{ type: "send_whatsapp", template_id: utilityTpl }]);
    const noa = await contact({ first: "נועה" });
    expect(await runStep(plain, noa, { type: "send_whatsapp", template_id: utilityTpl })).toBeNull();
    const plainSend = await sendOf((await stepJob(plain, noa)).id);
    expect(plainSend).toMatchObject({ variable_fields: null });
    expect((plainSend?.variables as string[]).slice(0, 2)).toEqual(["נועה", "סטודיו תשובות"]);
    // the run checks the fields too
    expect((await pgError(runStep(plain, await contact(), { ...stepJson, fields: ["deal_name", "today", "today"] }))).message).toContain("fields are not valid");
  });

  it("(883) ב: the service-only rule is decided when the run starts and kept on the run, so a rule deleted mid-chain still narrows", async () => {
    const payment = await adminRule([{ type: "send_whatsapp", template_id: utilityTpl }], "payment_link_failed");
    const promo = await adminRule([{ type: "send_whatsapp", template_id: marketingTpl }]);
    const dana = await contact({ first: "דנה" });
    const run = (automation: string, chain: string[] | null) =>
      asAdmin(async (q) =>
        (
          await one<{ id: string; s: string }>(
            q,
            `insert into public.automation_runs (organization_id, automation_id, entity_type, entity_id, run_key, status, chain)
             values ($1, $2, 'contact', $3, $4, 'success', $5) returning id, service_only as s`,
            [org, automation, dana, `test:${next()}`, chain === null ? null : JSON.stringify(chain)],
          )
        ),
      );
    const chained = await run(promo, [payment, promo]);
    expect(chained.s).toBe("chain");
    expect((await run(promo, [promo])).s).toBe("none");
    expect((await run(payment, [payment])).s).toBe("payment_link");
    // a client cannot read or write the decision
    const read = await asAdmin(async (q) => one<{ s: boolean }>(q, "select has_column_privilege('authenticated', 'public.automation_runs', 'service_only', 'select') as s"));
    expect(read.s).toBe(false);
    // the payment rule removed mid-chain: the run still narrows (as a retry or a resumed wait reads it)
    await asAdmin((q) => q("delete from public.automations where id = $1", [payment]));
    expect(await runStep(promo, dana, { type: "send_whatsapp", template_id: marketingTpl }, { run: chained.id })).toBe(
      "a rule started by a payment rule sends a service template only",
    );
    const reason = await asAdmin(async (q) => {
      await q("select set_config('app.automation_run_id', $1, true)", [chained.id]);
      return (await one<{ r: string | null }>(q, "select app.automation_service_only_reason(a) as r from public.automations a where a.id = $1", [promo])).r;
    });
    expect(reason).toBe("chain");
    // a run whose decision is none sends the marketing template
    const free = await run(promo, [promo]);
    expect(await runStep(promo, dana, { type: "send_whatsapp", template_id: marketingTpl }, { run: free.id })).toBeNull();
  });

  it("(884) ב: the meeting link button: a utility meeting template only; the composer mints the customer's link last", async () => {
    // the button's rules
    expect(
      await pgError(template({ name: "btn_promo", category: "marketing", body: 'פרסומת: שלום {{1}}. להסרה השיבו "הסר"', button: "שינוי" })),
    ).toMatchObject({ hint: "whatsapp_template:button" });
    expect(await pgError(template({ name: "btn_long", body: "שלום {{1}} {{2}} {{3}}", button: "x".repeat(26) }))).toMatchObject({
      hint: "whatsapp_template:button",
    });
    // no bidi, zero-width or control character in the button's text
    for (const hidden of ["\u200f", "\u200b", "\u202e", "\u0007"]) {
      expect(await pgError(template({ name: `btn_hidden_${next()}`, body: "שלום {{1}} {{2}} {{3}}", button: `שינוי${hidden}` }))).toMatchObject({
        hint: "whatsapp_template:button",
      });
    }
    const meetingTpl = await template({ name: "btn_meeting", body: "שלום {{1}}, הפגישה ב-{{2}} בשעה {{3}}.", button: "  שינוי או ביטול  " });
    expect(
      await asUser(owner.id, async (q) => (await one<{ t: string }>(q, "select button_text as t from public.whatsapp_cloud_templates where id = $1", [meetingTpl])).t),
    ).toBe("שינוי או ביטול");
    expect(
      await pgError(asUser(owner.id, (q) => q("update public.whatsapp_cloud_templates set automatic_kind = 'collection_reminder' where id = $1", [meetingTpl]))),
    ).toMatchObject({ hint: "whatsapp_template:button" });
    expect(
      await asUser(owner.id, async (q) => (await q("update public.whatsapp_cloud_templates set automatic_kind = 'meeting_confirm' where id = $1", [meetingTpl])).rowCount),
    ).toBe(1);
    expect(await submit(meetingTpl)).toMatchObject({ status: "approved" });
    // content now: changed only while draft or rejected
    expect(
      await pgError(asUser(owner.id, (q) => q("update public.whatsapp_cloud_templates set button_text = 'אחר' where id = $1", [meetingTpl]))),
    ).toMatchObject({ hint: "whatsapp_template:locked" });
    // never an automation's or a person's card send
    expect(await pgError(saveRule(owner, [{ type: "send_whatsapp", template_id: meetingTpl }]))).toMatchObject({ hint: "automation:whatsapp_template" });
    const lee = await contact({ first: "לי" });
    expect(
      await pgError(asUser(owner.id, (q) => q("select public.whatsapp_send($1, 'contact', $2, null, $3, $4)", [org, lee, meetingTpl, ["לי", "מחר", "10:00"]]))),
    ).toMatchObject({ hint: "whatsapp_send:template_button" });

    // a meeting message: the link minted after the charge, its token the button's suffix
    const m = await asUser(owner.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          `insert into public.meetings (organization_id, title, starts_at, ends_at, contact_id, reminder_minutes)
           values ($1, 'פגישה', now() + interval '3 hours', now() + interval '4 hours', $2, 15) returning id`,
          [org, lee],
        )
      ).id,
    );
    const job = await asAdmin(async (q) => one<{ id: string; payload: Answer }>(q, "select id, payload from app.jobs where payload ->> 'meeting_id' = $1 order by created_at desc limit 1", [m]));
    expect(job.payload.channel).toBe("whatsapp");
    const answer = await compose(await claim(job.id));
    expect(answer).toMatchObject({ kind: "template", template_name: "btn_meeting" });
    expect(answer.button_url_suffix).toMatch(/^[0-9a-f]{64}$/);
    const link = await asAdmin(async (q) =>
      one<{ ok: boolean }>(q, "select token_hash = encode(sha256(convert_to($2, 'UTF8')), 'hex') as ok from app.booking_manage_links where meeting_id = $1", [m, answer.button_url_suffix]),
    );
    expect(link.ok).toBe(true);
    expect(await sendOf(job.id)).toMatchObject({ charged: true, refunded: false });
    await finish(job.id);

    const meetingJob = async (contactId: string, hours: number) => {
      const meetingId = await asUser(owner.id, async (q) =>
        (
          await one<{ id: string }>(
            q,
            `insert into public.meetings (organization_id, title, starts_at, ends_at, contact_id, reminder_minutes)
             values ($1, 'פגישה', now() + make_interval(hours => $3), now() + make_interval(hours => $3 + 1), $2, 15) returning id`,
            [org, contactId, hours],
          )
        ).id,
      );
      return asAdmin(async (q) => one<{ id: string }>(q, "select id from app.jobs where payload ->> 'meeting_id' = $1 order by created_at desc limit 1", [meetingId]));
    };

    // a WhatsApp meeting send whose template has no button gets no link through meeting_reminder_link (a live lease)
    const plainMeetingTpl = await template({ name: "btn_none_meeting", body: "היי {{1}}, {{2}} {{3}}." });
    expect(await submit(plainMeetingTpl)).toMatchObject({ status: "approved" });
    const job2 = await meetingJob(await contact({ first: "שי" }), 5);
    const lease2 = await claim(job2.id);
    await asAdmin((q) => q("update app.whatsapp_sends set template_id = $2 where job_id = $1", [job2.id, plainMeetingTpl]));
    expect(await asService(async (q) => (await one<{ r: Answer }>(q, "select public.meeting_reminder_link($1, $2) as r", [job2.id, lease2.lease])).r)).toEqual({
      refused: "no_link_field",
    });
    // with the button template back, the same live lease mints
    await asAdmin((q) => q("update app.whatsapp_sends set template_id = $2 where job_id = $1", [job2.id, meetingTpl]));
    expect((await asService(async (q) => (await one<{ r: Answer }>(q, "select public.meeting_reminder_link($1, $2) as r", [job2.id, lease2.lease])).r)).token).toMatch(
      /^[0-9a-f]{64}$/,
    );
    await finish(job2.id);

    // link_refused: the mint refuses after the charge (forced inside one rolled-back transaction): nothing is sent, the
    // count and the charge go back
    const job3 = await meetingJob(await contact({ first: "עדי" }), 7);
    const lease3 = await claim(job3.id);
    const sentinel = new Error("rollback");
    let seen: Answer | null = null;
    await asAdmin(async (q) => {
      const before = (await one<{ b: string }>(q, "select balance_agorot::text as b from app.whatsapp_balances where organization_id = $1", [org])).b;
      const usage = () =>
        one<{ u: string }>(
          q,
          "select coalesce(sum(messages), 0)::text || '/' || coalesce(sum(amount_agorot), 0)::text as u from app.whatsapp_usage_months where organization_id = $1",
          [org],
        );
      const usageBefore = (await usage()).u;
      await q(`create or replace function public.meeting_reminder_link(p_job uuid, p_lease uuid) returns jsonb language sql as $f$ select '{"refused":"business"}'::jsonb $f$`);
      const r = (await one<{ r: Answer }>(q, "select public.whatsapp_job_compose($1, $2) as r", [job3.id, lease3.lease])).r;
      const after = (await one<{ b: string }>(q, "select balance_agorot::text as b from app.whatsapp_balances where organization_id = $1", [org])).b;
      const usageAfter = (await usage()).u;
      const state = await one<Answer>(
        q,
        `select j.usage_counted, s.charged_at is not null as charged, s.refunded_at is not null as refunded
           from app.jobs j join app.whatsapp_sends s on s.job_id = j.id where j.id = $1`,
        [job3.id],
      );
      const refund = await one<{ n: number }>(
        q,
        "select count(*)::int as n from app.whatsapp_balance_movements where organization_id = $1 and kind = 'refund' and ref_id = $2",
        [org, job3.id],
      );
      seen = { r, before, after, usageBefore, usageAfter, ...state, refunds: refund.n };
      throw sentinel;
    }).catch((error) => {
      if (error !== sentinel) throw error;
    });
    expect(seen).toMatchObject({ r: { refused: "link_refused" }, usage_counted: false, charged: true, refunded: true, refunds: 1 });
    const s3 = seen as unknown as { before: string; after: string; usageBefore: string; usageAfter: string };
    expect(s3.after).toBe(s3.before);
    // WA-06's monthly usage given back too (the charge's messages and amount)
    expect(s3.usageAfter).toBe(s3.usageBefore);
    await finish(job3.id);
  });
});

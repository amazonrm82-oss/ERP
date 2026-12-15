import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = Record<string, unknown>;
type Claimed = { id: string; lease: string };

const KEY = "test-consent-key";
const envelope = (body: string) => `ps1.1.AAAAAAAAAAAAAAAA.${body}.BBBBBBBBBBBBBBBBBBBBBB`;

/**
 * PKG-03 on WhatsApp (owner's answer (773) ג): owners and admins mark an approved utility Cloud template with 3 variables as
 * the business's punch card notice (low | expiry). The chooser picks WhatsApp only when the contact prefers it and such a
 * template can go to them (the key, a verified connection, a loaded and priced wallet, a phone and first name); otherwise the
 * next channel as before, with no notice to the owners. A WhatsApp choice queues a send row with no sender and the mark
 * 'punch_card', and the composer judges it as PKG-03's sender: the card re-read, the key and the switch, the values again.
 */
describe("punch card notices on WhatsApp (PKG-03, owner (773) ג)", () => {
  let owner: U, admin: U, member: U, rep: U, outsider: U;
  let org: string, otherOrg: string;
  let product: string;
  let zone: string;
  let seq = (process.pid % 100000) * 1000 + 700;
  const next = () => (seq += 1);
  let savedPrices: Answer[] = [];
  let hadFake: string | null = null;
  const FEATURES = { products: true, payments: true, punch_cards: true, whatsapp_inbox: true };

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const run = () => asAdmin((q) => q("select app.send_punch_card_alerts($1)", [[org]]));
  const phone = () => `05${String(20000000 + next()).slice(-8)}`;
  const contact = (fields: { first?: string | null; preferred?: string | null; locale?: string | null } = {}) =>
    asAdmin(async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.contacts (organization_id, first_name, owner_id, phone, preferred_channel, preferred_locale) values ($1, $2, $3, $4, $5, $6) returning id",
          [org, fields.first === undefined ? "דנה" : fields.first, rep.id, phone(), fields.preferred === undefined ? "whatsapp" : fields.preferred, fields.locale ?? null],
        )
      ).id,
    );
  const card = (contactId: string) => asUser(owner.id, async (q) => (await one<{ id: string }>(q, "select public.punch_card_open($1, $2, $3, null, true) as id", [org, contactId, product])).id);
  const addEntry = (cardId: string) => asAdmin((q) => q("insert into public.punch_card_uses (organization_id, card_id, used_on) values ($1, $2, current_date)", [org, cardId]));
  const jobs = (contactId: string) =>
    asAdmin(async (q) =>
      (
        await q<{ id: string; payload: Answer; send: Answer | null }>(
          `select j.id, j.payload,
                  (select jsonb_build_object('automatic', s.automatic, 'notice_kind', s.notice_kind, 'sent_by', s.sent_by, 'kind', s.kind, 'category', s.category,
                                             'template_id', s.template_id, 'variables', s.variables)
                     from app.whatsapp_sends s where s.job_id = j.id) as send
             from app.jobs j where j.organization_id = $1 and j.payload ->> 'contact_id' = $2 order by j.created_at, j.id`,
          [org, contactId],
        )
      ).rows,
    );
  const template = (who: U, fields: { name: string; body: string; category?: string; language?: string }) =>
    asUser(who.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.whatsapp_cloud_templates (organization_id, name, language, category, body) values ($1, $2, $3, $4, $5) returning id",
          [org, fields.name, fields.language ?? "he", fields.category ?? "utility", fields.body],
        )
      ).id,
    );
  const mark = (who: U, id: string, kind: string | null) =>
    asUser(who.id, async (q) => (await q("update public.whatsapp_cloud_templates set punch_card_kind = $2 where id = $1", [id, kind])).rowCount);
  const submit = (id: string) => asUser(owner.id, async (q) => (await one<{ r: Answer }>(q, "select public.whatsapp_template_submit($1, $2) as r", [org, id])).r);
  const refusalNotices = () =>
    asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and type = 'system' and body like '%WhatsApp%'", [org]));
  const claim = async (jobId: string): Promise<Claimed> => {
    await asAdmin((q) => q("update app.jobs set next_run_at = now() - interval '1 second' where id = $1", [jobId]));
    const rows = await asService(async (q) => (await one<{ r: Claimed[] }>(q, "select public.claim_jobs(array['message.send'], 100, 120, array['whatsapp']) as r")).r);
    const job = rows.find((r) => r.id === jobId);
    expect(job, "claimed").toBeDefined();
    await asAdmin((q) => q("update app.jobs set send_checked_lease = lease_id, usage_counted = true where id = $1", [jobId]));
    return job as Claimed;
  };
  const compose = (job: Claimed) => asService(async (q) => (await one<{ r: Answer }>(q, "select public.whatsapp_job_compose($1, $2) as r", [job.id, job.lease])).r);

  let low: string;

  beforeAll(async () => {
    owner = await createUser("pkwa-owner");
    org = await createOrg(owner.id, "סטודיו הוואטסאפ");
    admin = await addMember(org, owner.id, "admin", "pkwa-admin");
    member = await addMember(org, owner.id, "member", "pkwa-member");
    rep = await addMember(org, owner.id, "member", "pkwa-rep");
    outsider = await createUser("pkwa-outsider");
    otherOrg = await createOrg(outsider.id, "עסק זר");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(FEATURES)]));
    await asAdmin((q) => q("select app.sms_balance_move($1, 'grant', 5000, null, 5000, null, null)", [org]));
    zone = await asAdmin(async (q) =>
      (
        await one<{ z: string }>(
          q,
          `select z from unnest(array['Asia/Jerusalem', 'Asia/Tokyo', 'Pacific/Kiritimati', 'America/New_York', 'America/Los_Angeles', 'Europe/London', 'Asia/Kolkata', 'Pacific/Honolulu']) z
            where extract(hour from now() at time zone z) between 8 and 23 limit 1`,
        )
      ).z,
    );
    await asAdmin((q) => q("update public.organizations set timezone = $2 where id = $1", [org, zone]));
    const typeA = await asAdmin(async (q) => (await one<{ id: string }>(q, "select id from public.meeting_types where organization_id = $1 order by position, created_at, id limit 1", [org])).id);
    product = await asUser(owner.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          `insert into public.products (organization_id, name, kind, price_agorot, vat_kind, price_includes_vat, punch_entries, punch_validity_count, punch_validity_unit, punch_meeting_type_ids)
           values ($1, 'כרטיסיית יוגה', 'punch_card', 10000, 'taxable', true, 2, 3, 'months', $2) returning id`,
          [org, [typeA]],
        )
      ).id,
    );
    await asUser(owner.id, async (q) => {
      const updated = await q("update public.punch_card_alert_settings set customer_messages = true where organization_id = $1", [org]);
      if (updated.rowCount === 0) await q("insert into public.punch_card_alert_settings (organization_id, customer_messages) values ($1, true)", [org]);
    });
    // a live verified WhatsApp connection with a token (the proof is server-only; the test sets it as the future proof would)
    const conn = await asUser(owner.id, async (q) => {
      const made = (
        await one<{ id: string }>(
          q,
          "insert into public.integrations (organization_id, provider, external_id, name, config) values ($1, 'whatsapp_cloud', $2, 'המספר', '{}') returning id",
          [org, String(300000000000 + next())],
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
        `insert into app.whatsapp_prices (category, meta_cost_agorot, price_agorot) values ('utility', 20, 20)
         on conflict (category) do update set price_agorot = excluded.price_agorot`,
      );
    });
    // review 3: a worker with a WhatsApp provider asked for the channel (claim_jobs stamps it)
    await asService((q) => q("select public.claim_jobs(array['message.send'], 1, 120, array['whatsapp'])"));
    // the job's first look at the business seeds the SMS notices and starts its alerts
    await run();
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

  it("the mark: owners and admins, a utility template with 3 variables, one per kind and language", async () => {
    low = await template(owner, { name: "punch_low", body: "שלום {{1}}, בכרטיסייה {{2}} {{3}}." });
    const two = await template(owner, { name: "punch_two", body: "שלום {{1}}, בכרטיסייה {{2}}." });
    const marketing = await template(owner, { name: "punch_promo", category: "marketing", body: 'פרסומת: שלום {{1}} {{2}} {{3}}. להסרה השיבו "הסר"' });
    // a member never marks one (the update policy: owners and admins); an outsider neither
    expect(await mark(member, low, "low")).toBe(0);
    expect(await mark(outsider, low, "low")).toBe(0);
    expect(await pgError(mark(owner, two, "low"))).toMatchObject({ hint: "whatsapp_template:punch_card" });
    expect(await pgError(mark(owner, marketing, "low"))).toMatchObject({ hint: "whatsapp_template:punch_card" });
    expect((await pgError(mark(owner, low, "sometimes"))).code).toBe("23514");
    expect(await mark(admin, low, "low")).toBe(1);
    // one per business, kind and language
    const again = await template(owner, { name: "punch_low_again", body: "היי {{1}}, {{2}}: {{3}}." });
    expect((await pgError(mark(owner, again, "low"))).code).toBe("23505");
    // a marked draft keeps its shape: its body never loses a variable
    expect(
      await pgError(asUser(owner.id, (q) => q("update public.whatsapp_cloud_templates set body = 'שלום {{1}}, {{2}}' where id = $1", [low]))),
    ).toMatchObject({ hint: "whatsapp_template:punch_card" });
    // the mark is readable by members
    expect(await asUser(member.id, async (q) => (await one<{ k: string }>(q, "select punch_card_kind as k from public.whatsapp_cloud_templates where id = $1", [low])).k)).toBe("low");
    for (const id of [two, marketing, again]) await asUser(owner.id, (q) => q("delete from public.whatsapp_cloud_templates where id = $1", [id]));
  });

  it("until the template is approved (or without a wallet) the notice goes by SMS, and the owners are not told", async () => {
    const before = await refusalNotices();
    const dana = await contact();
    await addEntry(await card(dana));
    await run();
    expect((await jobs(dana)).map((j) => j.payload.channel)).toEqual(["sms"]);
    // approved, but the wallet was never loaded
    expect(await submit(low)).toMatchObject({ status: "approved" });
    const ron = await contact({ first: "רון" });
    await addEntry(await card(ron));
    await run();
    expect((await jobs(ron)).map((j) => j.payload.channel)).toEqual(["sms"]);
    expect(await refusalNotices()).toBe(before);
  });

  it("an approved marked template: a WhatsApp job with an automatic send row, the values from the card; composed and charged", async () => {
    await asAdmin((q) => q("select app.whatsapp_balance_move($1, 'grant', 5000, null, null, null, null)", [org]));
    const before = await refusalNotices();
    const noa = await contact({ first: "נועה" });
    const id = await card(noa);
    await addEntry(id);
    await run();
    const got = await jobs(noa);
    expect(got).toHaveLength(1);
    expect(got[0].payload).toMatchObject({ channel: "whatsapp", contact_id: noa, message_type: "punch_card_notice", punch_card_id: id });
    expect(got[0].payload).not.toHaveProperty("template_id");
    expect(got[0].send).toEqual({
      automatic: "punch_card",
      notice_kind: "low",
      sent_by: null,
      kind: "template",
      category: "utility",
      template_id: low,
      variables: ["נועה", "כרטיסיית יוגה", "נשארה כניסה אחת"],
    });
    // a person who prefers SMS still gets SMS
    const sms = await contact({ first: "גל", preferred: "sms" });
    await addEntry(await card(sms));
    await run();
    expect((await jobs(sms)).map((j) => j.payload.channel)).toEqual(["sms"]);
    // the composer: no sender needed for this send; the template with the values; the wallet charged
    const answer = await compose(await claim(got[0].id));
    expect(answer).toMatchObject({ kind: "template", template_name: "punch_low", language: "he", variables: ["נועה", "כרטיסיית יוגה", "נשארה כניסה אחת"] });
    expect(
      await asAdmin(async (q) => (await one<{ c: boolean }>(q, "select charged_at is not null as c from app.whatsapp_sends where job_id = $1", [got[0].id])).c),
    ).toBe(true);
    expect(await refusalNotices()).toBe(before);
  });

  it("the composer judges PKG-03's sender: the card, the switch, the mark; the values filled again", async () => {
    const queued = async (first: string) => {
      const c = await contact({ first });
      const id = await card(c);
      await addEntry(id);
      await run();
      const got = await jobs(c);
      expect(got.map((j) => j.payload.channel)).toEqual(["whatsapp"]);
      return { contact: c, card: id, job: got[0].id };
    };
    // the values follow the card: a use returned before the send
    const a = await queued("אבי");
    await asAdmin((q) => q("update public.punch_card_uses set returned_at = now(), return_kind = 'manual', return_reason = 'טעות' where card_id = $1", [a.card]));
    expect(await compose(await claim(a.job))).toMatchObject({ variables: ["אבי", "כרטיסיית יוגה", "נשארו 2 כניסות"] });
    // a cancelled card
    const b = await queued("בני");
    await asAdmin((q) => q("update public.punch_cards set status = 'cancelled', cancelled_at = now(), cancel_reason = 'בדיקה' where id = $1", [b.card]));
    expect(await compose(await claim(b.job))).toEqual({ refused: "card_changed" });
    // the business's switch turned off
    const c = await queued("גיל");
    await asUser(owner.id, (q) => q("update public.punch_card_alert_settings set customer_messages = false where organization_id = $1", [org]));
    expect(await compose(await claim(c.job))).toEqual({ refused: "messages_off" });
    await asUser(owner.id, (q) => q("update public.punch_card_alert_settings set customer_messages = true where organization_id = $1", [org]));
    // the template unmarked
    const d = await queued("דור");
    expect(await mark(owner, low, null)).toBe(1);
    expect(await compose(await claim(d.job))).toEqual({ refused: "template_changed" });
    expect(await mark(owner, low, "low")).toBe(1);
    // a person's send with no sender is still refused (the mark is the only exception)
    const e = await queued("ערן");
    await asAdmin(async (q) => {
      await q("set session_replication_role = replica");
      await q("update app.whatsapp_sends set automatic = null where job_id = $1", [e.job]);
      await q("set session_replication_role = origin");
    });
    expect(await compose(await claim(e.job))).toEqual({ refused: "whatsapp_sender_gone" });
    await asAdmin((q) => q("update app.whatsapp_sends set automatic = 'punch_card' where job_id = $1", [e.job]));
  });

  it("an English customer reaches WhatsApp only through an English template; a contact with no first name gets SMS", async () => {
    const en = await contact({ first: "Dana", locale: "en" });
    await addEntry(await card(en));
    await run();
    expect((await jobs(en)).map((j) => j.payload.channel)).not.toContain("whatsapp");
    const noName = await contact({ first: null });
    await addEntry(await card(noName));
    await run();
    expect((await jobs(noName)).map((j) => j.payload.channel)).toEqual(["sms"]);
    // an English template marked and approved: the English customer's next notice goes on WhatsApp, in English values
    const enTpl = await template(owner, { name: "punch_low", language: "en", body: "Hi {{1}}, your card {{2}}: {{3}}." });
    expect(await mark(owner, enTpl, "low")).toBe(1);
    expect(await submit(enTpl)).toMatchObject({ status: "approved" });
    const en2 = await contact({ first: "Tom", locale: "en" });
    await addEntry(await card(en2));
    await run();
    const got = await jobs(en2);
    expect(got.map((j) => j.payload.channel)).toEqual(["whatsapp"]);
    expect(got[0].send).toMatchObject({ template_id: enTpl, variables: ["Tom", "כרטיסיית יוגה", "1 entry left"] });
  });

  const queuedWa = async (first: string) => {
    const c = await contact({ first });
    const id = await card(c);
    await addEntry(id);
    await run();
    const got = await jobs(c);
    expect(got.map((j) => j.payload.channel)).toEqual(["whatsapp"]);
    return { contact: c, card: id, job: got[0].id };
  };

  it("review 1, 3: no room for a utility charge, or no worker asking for WhatsApp, = SMS", async () => {
    // a price above what the wallet holds plus the overdraft
    await asAdmin((q) => q("update app.whatsapp_prices set price_agorot = 100000 where category = 'utility'"));
    const poor = await contact({ first: "עני" });
    await addEntry(await card(poor));
    await run();
    expect((await jobs(poor)).map((j) => j.payload.channel)).toEqual(["sms"]);
    await asAdmin((q) => q("update app.whatsapp_prices set price_agorot = 20 where category = 'utility'"));
    // no worker asked for the channel in the last day
    await asAdmin((q) => q("update app.message_channels_asked set last_asked_at = now() - interval '2 days' where channel = 'whatsapp'"));
    const unasked = await contact({ first: "שקט" });
    await addEntry(await card(unasked));
    await run();
    expect((await jobs(unasked)).map((j) => j.payload.channel)).toEqual(["sms"]);
    await asService((q) => q("select public.claim_jobs(array['message.send'], 1, 120, array['whatsapp'])"));
    expect(await asAdmin(async (q) => (await one<{ a: boolean }>(q, "select app.message_channel_asked('whatsapp') as a")).a)).toBe(true);
  });

  it("review 2: a card whose values cannot be filled goes by SMS, and the notice row keeps its job", async () => {
    const odd = await contact({ first: "רוני" });
    const id = await card(odd);
    // four spaces in a row: a value Meta refuses
    await asAdmin((q) => q("update public.punch_cards set name = 'יוגה    מתקדמת' where id = $1", [id]));
    expect(
      await asAdmin(async (q) => (await one<{ j: string | null }>(q, "select app.punch_card_whatsapp_enqueue($1, $2, $3, 'low', $4, null) as j", [org, odd, id, low])).j),
    ).toBeNull();
    await addEntry(id);
    await run();
    expect((await jobs(odd)).map((j) => j.payload.channel)).toEqual(["sms"]);
    const row = await asAdmin(async (q) => one<{ job: string | null }>(q, "select job_id as job from app.punch_card_customer_notices where card_id = $1 and kind = 'low'", [id]));
    expect(row.job).not.toBeNull();
  });

  it("review 7: pause, a business that cannot write, a card past its last day and a changed mark are refused at compose", async () => {
    const a = await queuedWa("עדי");
    await asAdmin((q) => q("insert into public.org_sending_pauses (organization_id, paused, reason) values ($1, true, 'בדיקה') on conflict (organization_id) do update set paused = true", [org]));
    expect(await compose(await claim(a.job))).toEqual({ refused: "paused" });
    await asAdmin((q) => q("update public.org_sending_pauses set paused = false, reason = null where organization_id = $1", [org]));
    const b = await queuedWa("בר");
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    expect(await compose(await claim(b.job))).toEqual({ refused: "not_writable" });
    await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
    const c = await queuedWa("חן");
    await asAdmin((q) => q("update public.punch_cards set expires_on = (now() at time zone $2)::date - 1 where id = $1", [c.card, zone]));
    expect(await compose(await claim(c.job))).toEqual({ refused: "card_changed" });
    // the template now marked for the other kind
    const d = await queuedWa("דנה");
    expect(await mark(owner, low, "expiry")).toBe(1);
    expect(await compose(await claim(d.job))).toEqual({ refused: "template_changed" });
    expect(await mark(owner, low, "low")).toBe(1);
  });

  it("an expiry notice on WhatsApp, and a notice to the payer", async () => {
    const exp = await template(owner, { name: "punch_expiry", body: "שלום {{1}}, הכרטיסייה {{2}} בתוקף עד {{3}}." });
    expect(await mark(owner, exp, "expiry")).toBe(1);
    expect(await submit(exp)).toMatchObject({ status: "approved" });
    const holder = await contact({ first: "יעל" });
    const id = await card(holder);
    await asAdmin((q) =>
      q("update public.punch_cards set activated_at = now() - interval '60 days', expires_on = (now() at time zone $2)::date + 5 where id = $1", [id, zone]),
    );
    await run();
    const got = await jobs(holder);
    expect(got.map((j) => j.payload.channel)).toEqual(["whatsapp"]);
    const day = await asAdmin(async (q) => (await one<{ d: string }>(q, "select app.sms_hebrew_date((now() at time zone $1)::date + 5, false) as d", [zone])).d);
    expect(got[0].send).toMatchObject({ notice_kind: "expiry", template_id: exp, variables: ["יעל", "כרטיסיית יוגה", day] });
    expect(await compose(await claim(got[0].id))).toMatchObject({ template_name: "punch_expiry", variables: ["יעל", "כרטיסיית יוגה", day] });

    // a card another contact paid for: the payer (who prefers WhatsApp) gets the notice too, and the composer accepts the payer
    const holder2 = await contact({ first: "מאיה", preferred: "sms" });
    const payer = await contact({ first: "אבא" });
    const id2 = await card(holder2);
    await asAdmin((q) => q("update public.punch_cards set payer_contact_id = $2 where id = $1", [id2, payer]));
    await addEntry(id2);
    await run();
    expect((await jobs(holder2)).map((j) => j.payload.channel)).toEqual(["sms"]);
    const paid = await jobs(payer);
    expect(paid.map((j) => j.payload.channel)).toEqual(["whatsapp"]);
    expect(paid[0].send).toMatchObject({ variables: ["אבא", "כרטיסיית יוגה", "נשארה כניסה אחת"] });
    expect(await compose(await claim(paid[0].id))).toMatchObject({ kind: "template", variables: ["אבא", "כרטיסיית יוגה", "נשארה כניסה אחת"] });
  });

  it("nothing crosses businesses; the new functions reach no client role; the send row's shape holds", async () => {
    // another business's template is never chosen
    expect(
      await asAdmin(async (q) =>
        (await one<{ t: string | null }>(q, "select app.punch_card_whatsapp_template($1, (select id from public.contacts where organization_id = $2 limit 1), 'low') as t", [otherOrg, org])).t,
      ),
    ).toBeNull();
    const acl = await asAdmin(async (q) =>
      (
        await q<{ name: string; acl: string | null }>(
          `select p.oid::regprocedure::text as name, array_to_string(p.proacl, ',') as acl from pg_proc p
            where p.proname in ('punch_card_whatsapp_template', 'punch_card_whatsapp_values', 'punch_card_whatsapp_enqueue', 'punch_card_notice_template', 'punch_card_notice_choice', 'message_channel_asked')
              and p.pronamespace = 'app'::regnamespace`,
        )
      ).rows,
    );
    expect(acl).toHaveLength(6);
    for (const r of acl) expect(r.acl ?? "", r.name).not.toMatch(/(anon|authenticated|service_role)=/);
    // automatic only for a utility template to a contact with no sender
    expect(
      (
        await pgError(
          asAdmin((q) =>
            q(
              `insert into app.whatsapp_sends (job_id, organization_id, contact_id, kind, template_id, variables, category, sent_by, automatic)
               select j.id, j.organization_id, (j.payload ->> 'contact_id')::uuid, 'template', s.template_id, s.variables, 'utility', $2, 'punch_card'
                 from app.jobs j join app.whatsapp_sends s on s.job_id = j.id where j.organization_id = $1 limit 1
               on conflict (job_id) do update set sent_by = excluded.sent_by`,
              [org, owner.id],
            ),
          ),
        )
      ).code,
    ).toBe("23514");
  });
});

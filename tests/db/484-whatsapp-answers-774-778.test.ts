import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, insertLead, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = Record<string, unknown>;
type Claimed = { id: string; lease: string };

const KEY = "test-consent-key";
const envelope = (body: string) => `ps1.1.AAAAAAAAAAAAAAAA.${body}.BBBBBBBBBBBBBBBBBBBBBB`;
const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];

let seq = (process.pid % 100000) * 1000 + 300;
const next = () => (seq += 1);

const connect = async (who: U, org: string, num: string) => {
  const made = await asUser(who.id, async (q) => {
    const id = (
      await one<{ id: string }>(
        q,
        "insert into public.integrations (organization_id, provider, external_id, name, config) values ($1, 'whatsapp_cloud', $2, 'המספר', '{}') returning id",
        [org, num],
      )
    ).id;
    await q("select public.integration_secret_set($1, $2, $3, 1)", [org, id, envelope(`VG9rZW4${org.slice(0, 4)}`)]);
    return id;
  });
  await asAdmin((q) => q("update public.integrations set verified_at = now() where id = $1", [made]));
};
const features = (org: string, f: Record<string, boolean>) =>
  asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(f)]));

/**
 * Owner's answers of 15 December 2026: (774) ב a one-time notice when a punch card notice template moves to WhatsApp;
 * (775) ב an automatic WhatsApp punch card notice refused after queueing goes once to the next channel, never past a
 * block; (776) ב two DRAFT Cloud templates seeded once; (777) א audio and video are record files (25 MB like any file);
 * (778) ב an opt-out from an unknown number records only the block.
 */
describe("punch card notices on WhatsApp: (774) ב, (775) ב", () => {
  let owner: U, admin: U, member: U, rep: U, outsider: U;
  let org: string, otherOrg: string;
  let product: string;
  let zone: string;
  let low: string;
  let savedPrices: Answer[] = [];
  let hadFake: string | null = null;
  const FEATURES = { products: true, payments: true, punch_cards: true, whatsapp_inbox: true };

  const run = () => asAdmin((q) => q("select app.send_punch_card_alerts($1)", [[org]]));
  const fallbacks = (orgs: string[] = [org]) =>
    asAdmin(async (q) => (await one<{ n: number }>(q, "select app.run_punch_card_whatsapp_fallbacks($1, 200) as n", [orgs])).n);
  const phone = () => `05${String(30000000 + next()).slice(-8)}`;
  const contact = (first: string, preferred = "whatsapp") =>
    asAdmin(async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.contacts (organization_id, first_name, owner_id, phone, preferred_channel) values ($1, $2, $3, $4, $5) returning id",
          [org, first, rep.id, phone(), preferred],
        )
      ).id,
    );
  const card = (contactId: string) =>
    asUser(owner.id, async (q) => (await one<{ id: string }>(q, "select public.punch_card_open($1, $2, $3, null, true) as id", [org, contactId, product])).id);
  const addEntry = (cardId: string) =>
    asAdmin((q) => q("insert into public.punch_card_uses (organization_id, card_id, used_on) values ($1, $2, current_date)", [org, cardId]));
  const jobs = (contactId: string) =>
    asAdmin(
      async (q) =>
        (
          await q<{ id: string; payload: Answer; status: string }>(
            "select j.id, j.payload, j.status from app.jobs j where j.organization_id = $1 and j.payload ->> 'contact_id' = $2 order by j.created_at, j.id",
            [org, contactId],
          )
        ).rows,
    );
  const outcome = (jobId: string) =>
    asAdmin(async (q) => (await q<Answer>("select refusal, outcome, fallback_job_id from app.punch_card_whatsapp_fallbacks where job_id = $1", [jobId])).rows[0]);
  const claim = async (jobId: string): Promise<Claimed> => {
    await asAdmin((q) => q("update app.jobs set next_run_at = now() - interval '1 second' where id = $1", [jobId]));
    const rows = await asService(async (q) => (await one<{ r: Claimed[] }>(q, "select public.claim_jobs(array['message.send'], 100, 120, array['whatsapp']) as r")).r);
    const job = rows.find((r) => r.id === jobId);
    expect(job, "claimed").toBeDefined();
    await asAdmin((q) => q("update app.jobs set send_checked_lease = lease_id, usage_counted = true where id = $1", [jobId]));
    return job as Claimed;
  };
  const compose = (job: Claimed) =>
    asService(async (q) => (await one<{ r: Answer }>(q, "select public.whatsapp_job_compose($1, $2) as r", [job.id, job.lease])).r);
  // the worker's end of a composer refusal (send-handler: final, no provider, the code kept)
  const finishRefused = (job: Claimed, code: string) =>
    asService((q) => q("select public.finish_job($1, $2, false, $3, true, true, null, null, $4)", [job.id, job.lease, `refused ${code}`, code]));
  const queuedWa = async (first: string) => {
    const c = await contact(first);
    const id = await card(c);
    await addEntry(id);
    await run();
    const got = await jobs(c);
    expect(got.map((j) => j.payload.channel)).toEqual(["whatsapp"]);
    return { contact: c, card: id, job: got[0].id, eventAt: got[0].payload.event_at };
  };
  const mark = (id: string, kind: string | null) =>
    asUser(owner.id, (q) => q("update public.whatsapp_cloud_templates set punch_card_kind = $2 where id = $1", [id, kind]));
  const notices = (userId: string) =>
    asAdmin((q) =>
      count(q, "select 1 from public.notifications where organization_id = $1 and user_id = $2 and entity_type = 'whatsapp_cloud_templates'", [org, userId]),
    );

  beforeAll(async () => {
    owner = await createUser("wa774-owner");
    org = await createOrg(owner.id, "סטודיו התשובות");
    admin = await addMember(org, owner.id, "admin", "wa774-admin");
    member = await addMember(org, owner.id, "member", "wa774-member");
    rep = await addMember(org, owner.id, "member", "wa774-rep");
    outsider = await createUser("wa774-outsider");
    otherOrg = await createOrg(outsider.id, "עסק זר");
    await features(org, FEATURES);
    await asAdmin((q) => q("select app.sms_balance_move($1, 'grant', 5000, null, 5000, null, null)", [org]));
    zone = await asAdmin(async (q) =>
      (
        await one<{ z: string }>(
          q,
          `select z from unnest(array['Asia/Jerusalem', 'Asia/Tokyo', 'Pacific/Kiritimati', 'America/New_York', 'America/Los_Angeles', 'Europe/London', 'Asia/Kolkata', 'Pacific/Honolulu']) z
            where extract(hour from now() at time zone z) between 8 and 22 limit 1`,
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
           values ($1, 'כרטיסיית פילאטיס', 'punch_card', 10000, 'taxable', true, 2, 3, 'months', $2) returning id`,
          [org, [typeA]],
        )
      ).id,
    );
    await asUser(owner.id, async (q) => {
      const updated = await q("update public.punch_card_alert_settings set customer_messages = true where organization_id = $1", [org]);
      if (updated.rowCount === 0) await q("insert into public.punch_card_alert_settings (organization_id, customer_messages) values ($1, true)", [org]);
    });
    await connect(owner, org, String(310000000000 + next()));
    await asAdmin(async (q) => {
      savedPrices = (await q<Answer>("select category, meta_cost_agorot, price_agorot from app.whatsapp_prices")).rows;
      hadFake = (await q<{ v: string }>("select value as v from app.settings where key = 'whatsapp_templates_fake'")).rows[0]?.v ?? null;
      await q("insert into app.settings (key, value) values ('whatsapp_templates_fake', 'on') on conflict (key) do update set value = excluded.value");
      await q("insert into app.settings (key, value) values ('consent_hash_key', $1) on conflict (key) do update set value = excluded.value", [KEY]);
      await q("insert into app.whatsapp_prices (category, meta_cost_agorot, price_agorot) values ('utility', 20, 20) on conflict (category) do update set price_agorot = excluded.price_agorot");
    });
    await asAdmin((q) => q("select app.whatsapp_balance_move($1, 'grant', 5000, null, null, null, null)", [org]));
    await asService((q) => q("select public.claim_jobs(array['message.send'], 1, 120, array['whatsapp'])"));
    // the SMS notices are seeded on the job's first look at the business
    await run();
    low = await asUser(owner.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.whatsapp_cloud_templates (organization_id, name, language, category, body) values ($1, 'pc_low_answers', 'he', 'utility', 'שלום {{1}}, בכרטיסייה {{2}} {{3}}.') returning id",
          [org],
        )
      ).id,
    );
    await mark(low, "low");
    await asUser(owner.id, (q) => q("select public.whatsapp_template_submit($1, $2)", [org, low]));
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

  it("(775) ב a composer refusal that is WhatsApp's own: one job on the next channel, the same card and event; once", async () => {
    const a = await queuedWa("אלה");
    await mark(low, null);
    const job = await claim(a.job);
    expect(await compose(job)).toEqual({ refused: "template_changed" });
    await finishRefused(job, "template_changed");
    await mark(low, "low");
    expect(await fallbacks()).toBeGreaterThanOrEqual(1);
    const after = await jobs(a.contact);
    expect(after).toHaveLength(2);
    const sms = after[1];
    expect(sms.payload).toMatchObject({ channel: "sms", contact_id: a.contact, message_type: "punch_card_notice", punch_card_id: a.card, event_at: a.eventAt });
    const smsTemplate = await asAdmin(async (q) =>
      (await one<{ id: string }>(q, "select id from public.message_templates where organization_id = $1 and notice_kind = 'punch_card_low' and channel = 'sms'", [org])).id,
    );
    expect(sms.payload.template_id).toBe(smsTemplate);
    expect(await outcome(a.job)).toEqual({ refusal: "template_changed", outcome: "fell_back", fallback_job_id: sms.id });
    // the fallback is not WhatsApp, so it is never judged again; a second run queues nothing
    expect(await asAdmin((q) => count(q, "select 1 from app.whatsapp_sends where job_id = $1", [sms.id]))).toBe(0);
    await fallbacks();
    await fallbacks();
    expect(await jobs(a.contact)).toHaveLength(2);
    expect(await asAdmin((q) => count(q, "select 1 from app.punch_card_whatsapp_fallbacks where job_id = $1", [a.job]))).toBe(1);
    // judging the same job directly again changes nothing
    expect(await asAdmin(async (q) => (await one<{ r: string }>(q, "select app.punch_card_whatsapp_fallback_one($1) as r", [a.job])).r)).toBe("judged");
  });

  it("(775) ב the wallet ran out for 24 hours: the next channel", async () => {
    const b = await queuedWa("בתיה");
    await asAdmin((q) =>
      q(
        "update app.jobs set status = 'dead', finished_at = now(), lease_id = null, locked_until = null, provider = null, last_error = 'refused whatsapp_balance_expired', provider_error_code = 'whatsapp_balance_expired' where id = $1",
        [b.job],
      ),
    );
    await fallbacks();
    expect((await jobs(b.contact)).map((j) => j.payload.channel)).toEqual(["whatsapp", "sms"]);
    expect(await outcome(b.job)).toMatchObject({ outcome: "fell_back", refusal: "whatsapp_balance_expired" });
  });

  it("(775) ב a block is never bypassed: a consent refusal (send check or composer) falls back nowhere", async () => {
    const c = await queuedWa("גאיה");
    await asAdmin((q) =>
      q("update app.jobs set status = 'refused', finished_at = now(), lease_id = null, locked_until = null, last_error = 'refused:consent_blocked' where id = $1", [c.job]),
    );
    const d = await queuedWa("דפנה");
    await asAdmin((q) =>
      q(
        "update app.jobs set status = 'dead', finished_at = now(), lease_id = null, locked_until = null, provider = null, last_error = 'refused consent_unknown', provider_error_code = 'consent_unknown' where id = $1",
        [d.job],
      ),
    );
    // the owners cancelled the waiting messages: no fallback either
    const e = await queuedWa("הדס");
    await asAdmin((q) =>
      q("update app.jobs set status = 'refused', finished_at = now(), lease_id = null, locked_until = null, last_error = 'refused:cap_cancelled' where id = $1", [e.job]),
    );
    await fallbacks();
    for (const x of [c, d, e]) {
      expect(await jobs(x.contact), x.job).toHaveLength(1);
      expect((await outcome(x.job)).outcome).toBe("blocked");
    }
    expect((await outcome(c.job)).refusal).toBe("consent_blocked");
  });

  it("(775) ב a message that may have reached Meta, a card no longer valid, a passed event: no fallback", async () => {
    const f = await queuedWa("פזית");
    await asAdmin((q) =>
      q(
        "update app.jobs set status = 'dead', finished_at = now(), lease_id = null, locked_until = null, provider = 'whatsapp_cloud', last_error = 'failed', provider_error_code = '131026' where id = $1",
        [f.job],
      ),
    );
    const g = await queuedWa("גלית");
    await asAdmin(async (q) => {
      await q("update app.jobs set status = 'refused', finished_at = now(), lease_id = null, locked_until = null, last_error = 'refused:no_address' where id = $1", [g.job]);
      await q("update public.punch_cards set status = 'cancelled', cancelled_at = now(), cancel_reason = 'בדיקה' where id = $1", [g.card]);
    });
    const h = await queuedWa("חיה");
    await asAdmin((q) =>
      q(
        "update app.jobs set status = 'refused', finished_at = now(), lease_id = null, locked_until = null, last_error = 'refused:no_address', payload = payload || jsonb_build_object('event_at', '2020-01-01T00:00:00Z') where id = $1",
        [h.job],
      ),
    );
    // a job still waiting is not judged yet
    const w = await queuedWa("ורד");
    await fallbacks();
    expect((await outcome(f.job)).outcome).toBe("not_whatsapp");
    expect((await outcome(g.job)).outcome).toBe("not_needed");
    expect((await outcome(h.job)).outcome).toBe("expired");
    expect(await outcome(w.job)).toBeUndefined();
    for (const x of [f, g, h, w]) expect(await jobs(x.contact), x.job).toHaveLength(1);
  });

  it("(775) ב another business's run never touches this business; the functions reach no client role", async () => {
    const k = await queuedWa("כנרת");
    await asAdmin((q) =>
      q("update app.jobs set status = 'refused', finished_at = now(), lease_id = null, locked_until = null, last_error = 'refused:no_address' where id = $1", [k.job]),
    );
    await fallbacks([otherOrg]);
    expect(await outcome(k.job)).toBeUndefined();
    await fallbacks();
    expect((await outcome(k.job)).outcome).toBe("fell_back");
    for (const fn of [
      "app.run_punch_card_whatsapp_fallbacks(uuid[], integer)",
      "app.punch_card_whatsapp_fallback_one(uuid)",
      "app.run_punch_card_whatsapp_drafts(uuid[])",
      "app.seed_punch_card_whatsapp_drafts(uuid)",
      "app.run_punch_card_whatsapp_upkeep()",
      "app.punch_card_template_whatsapp_notice()",
    ]) {
      for (const role of ["anon", "authenticated", "service_role"]) {
        const ok = await asAdmin(async (q) => (await one<{ ok: boolean }>(q, "select has_function_privilege($1, $2, 'execute') as ok", [role, fn])).ok);
        expect(ok, `${role} ${fn}`).toBe(false);
      }
    }
  });

  it("review (1): a send charged on an earlier lease may have reached Meta: no fallback", async () => {
    const m = await queuedWa("מירב");
    await asAdmin(async (q) => {
      await q("update app.whatsapp_sends set charged_at = now() - interval '1 hour', refunded_at = now() where job_id = $1", [m.job]);
      await q(
        "update app.jobs set status = 'dead', finished_at = now(), lease_id = null, locked_until = null, provider = null, last_error = 'refused template_changed', provider_error_code = 'template_changed' where id = $1",
        [m.job],
      );
    });
    await fallbacks();
    expect(await outcome(m.job)).toMatchObject({ outcome: "maybe_sent", refusal: "template_changed", fallback_job_id: null });
    expect(await jobs(m.contact)).toHaveLength(1);
  });

  it("review (3): the contact's number blocked on WhatsApp now: no fallback, whatever the refusal", async () => {
    const n = await queuedWa("נגה");
    const number = await asAdmin(async (q) => (await one<{ p: string }>(q, "select phone_e164 as p from public.contacts where id = $1", [n.contact])).p);
    await asAdmin(async (q) => {
      await q("select app.whatsapp_inbound_optout($1, $2, 'הסר')", [org, number]);
      await q("update app.jobs set status = 'refused', finished_at = now(), lease_id = null, locked_until = null, last_error = 'refused:no_address' where id = $1", [n.job]);
    });
    await fallbacks();
    expect(await outcome(n.job)).toMatchObject({ outcome: "blocked", refusal: "no_address" });
    expect(await jobs(n.contact)).toHaveLength(1);
  });

  it("(774) ב moving a punch card notice template to WhatsApp tells the owners and admins once; the template stays", async () => {
    const tpl = await asAdmin(async (q) =>
      (await one<{ id: string; channel: string }>(q, "select id, channel from public.message_templates where organization_id = $1 and notice_kind = 'punch_card_expiry'", [org])),
    );
    expect(tpl.channel).toBe("sms");
    const ownerBefore = await notices(owner.id);
    const moved = await asUser(owner.id, (q) => q("update public.message_templates set channel = 'whatsapp' where id = $1", [tpl.id]));
    expect(moved.rowCount).toBe(1);
    expect(await notices(owner.id)).toBe(ownerBefore + 1);
    expect(await notices(admin.id)).toBe(1);
    expect(await notices(member.id)).toBe(0);
    const note = await asAdmin(async (q) =>
      one<{ title: string; body: string; entity_id: string; type: string }>(
        q,
        "select title, body, entity_id, type from public.notifications where organization_id = $1 and user_id = $2 and entity_type = 'whatsapp_cloud_templates'",
        [org, admin.id],
      ),
    );
    expect(note).toMatchObject({ type: "system", entity_id: org });
    expect(note.title).toBe("תבנית הודעת הכרטיסייה לא פעילה");
    // review (2): it was the only SMS or email template of its kind: nothing carries the notice now
    expect(note.body).toContain("לא יישלחו ללקוחות עד שתהיה תבנית SMS או אימייל פעילה");
    expect(note.body).toContain("Meta");
    // never changed back
    expect(await asAdmin(async (q) => (await one<{ c: string }>(q, "select channel as c from public.message_templates where id = $1", [tpl.id])).c)).toBe("whatsapp");
    // back to SMS and again to WhatsApp: no second notice
    await asUser(owner.id, (q) => q("update public.message_templates set channel = 'sms' where id = $1", [tpl.id]));
    await asUser(owner.id, (q) => q("update public.message_templates set channel = 'whatsapp' where id = $1", [tpl.id]));
    expect(await notices(admin.id)).toBe(1);
    // a template that is not a punch card notice tells no one
    const plain = await asUser(owner.id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.message_templates (organization_id, name, channel, message_type, body) values ($1, 'הודעה רגילה 774', 'sms', 'marketing', 'שלום {שם פרטי}') returning id",
          [org],
        )
      ).id,
    );
    await asUser(owner.id, (q) => q("update public.message_templates set channel = 'whatsapp' where id = $1", [plain]));
    expect(await notices(admin.id)).toBe(1);
    await asUser(owner.id, (q) => q("update public.message_templates set channel = 'sms' where id = $1", [tpl.id]));

    // review (2), the other branch: another active SMS template of the same kind remains, so customers still get SMS
    const lowTpl = await asAdmin(async (q) =>
      (await one<{ id: string }>(q, "select id from public.message_templates where organization_id = $1 and notice_kind = 'punch_card_low' and channel = 'sms'", [org])).id,
    );
    await asAdmin((q) =>
      q(
        "insert into public.message_templates (organization_id, name, channel, message_type, body, notice_kind) values ($1, 'כרטיסייה נוספת 774', 'sms', 'punch_card_notice', 'שלום {שם פרטי}, בכרטיסייה {שם הכרטיסייה} {כניסות}.', 'punch_card_low')",
        [org],
      ),
    );
    await asUser(owner.id, (q) => q("update public.message_templates set channel = 'whatsapp' where id = $1", [lowTpl]));
    expect(await notices(admin.id)).toBe(2);
    const second = await asAdmin(async (q) =>
      one<{ body: string }>(
        q,
        "select body from public.notifications where organization_id = $1 and user_id = $2 and entity_type = 'whatsapp_cloud_templates' order by created_at desc, id desc limit 1",
        [org, admin.id],
      ),
    );
    expect(second.body).toContain("עד אז הלקוחות יקבלו SMS או אימייל");
    expect(second.body).not.toContain("לא יישלחו ללקוחות");
    await asUser(owner.id, (q) => q("update public.message_templates set channel = 'sms' where id = $1", [lowTpl]));
  });
});

describe("(776) ב two DRAFT WhatsApp templates for punch card notices", () => {
  let owner: U;
  const drafts = (org: string) =>
    asAdmin(
      async (q) =>
        (
          await q<Answer>(
            "select name, language, category, status, punch_card_kind, variables, created_by from public.whatsapp_cloud_templates where organization_id = $1 and name like 'punch_card_%' order by name",
            [org],
          )
        ).rows,
    );
  const seed = (org: string) => asAdmin(async (q) => (await one<{ n: number }>(q, "select app.run_punch_card_whatsapp_drafts($1) as n", [[org]])).n);
  const again = (org: string) => asAdmin((q) => q("update app.punch_card_whatsapp_draft_orgs set tried_on = null where organization_id = $1", [org]));

  beforeAll(async () => {
    owner = await createUser("wa776-owner");
  });

  it("a business with punch cards and WhatsApp gets the two drafts once, marked, never sent to Meta", async () => {
    const org = await createOrg(owner.id, "עסק טיוטות");
    await features(org, { punch_cards: true, whatsapp_inbox: true });
    expect(await seed(org)).toBe(2);
    expect(await drafts(org)).toEqual([
      { name: "punch_card_expiry", language: "he", category: "utility", status: "draft", punch_card_kind: "expiry", variables: 3, created_by: null },
      { name: "punch_card_low", language: "he", category: "utility", status: "draft", punch_card_kind: "low", variables: 3, created_by: null },
    ]);
    expect(
      await asAdmin(async (q) => (await q<Answer>("select kind, outcome, wording_version from app.punch_card_whatsapp_draft_seeds where organization_id = $1 order by kind", [org])).rows),
    ).toEqual([
      { kind: "expiry", outcome: "made", wording_version: "pc-wa-draft-1" },
      { kind: "low", outcome: "made", wording_version: "pc-wa-draft-1" },
    ]);
    // deleted by the business: never seeded again
    await asUser(owner.id, (q) => q("delete from public.whatsapp_cloud_templates where organization_id = $1 and name = 'punch_card_low'", [org]));
    await again(org);
    expect(await seed(org)).toBe(0);
    expect((await drafts(org)).map((d) => d.name)).toEqual(["punch_card_expiry"]);
  });

  it("without both keys nothing; an existing name or a marked kind is never overwritten; a full list waits", async () => {
    const noWa = await createOrg(owner.id, "בלי וואטסאפ");
    await features(noWa, { punch_cards: true, whatsapp_inbox: false });
    expect(await seed(noWa)).toBe(0);
    expect(await drafts(noWa)).toEqual([]);
    // review (7): not stamped while not eligible, so the keys gained later are served on the next run, the same day
    expect(await asAdmin((q) => count(q, "select 1 from app.punch_card_whatsapp_draft_orgs where organization_id = $1", [noWa]))).toBe(0);
    await features(noWa, { punch_cards: true, whatsapp_inbox: true });
    expect(await seed(noWa)).toBe(2);

    const named = await createOrg(owner.id, "שם קיים");
    await features(named, { punch_cards: true, whatsapp_inbox: true });
    await asUser(owner.id, (q) =>
      q("insert into public.whatsapp_cloud_templates (organization_id, name, language, category, body) values ($1, 'punch_card_low', 'he', 'utility', 'הטקסט שלי {{1}}')", [named]),
    );
    expect(await seed(named)).toBe(1);
    const mine = await drafts(named);
    expect(mine.find((d) => d.name === "punch_card_low")).toMatchObject({ punch_card_kind: null, variables: 1 });
    expect(
      await asAdmin(async (q) => (await q<Answer>("select kind, outcome from app.punch_card_whatsapp_draft_seeds where organization_id = $1 order by kind", [named])).rows),
    ).toEqual([
      { kind: "expiry", outcome: "made" },
      { kind: "low", outcome: "exists" },
    ]);

    const full = await createOrg(owner.id, "רשימה מלאה");
    await features(full, { punch_cards: true, whatsapp_inbox: true });
    await asAdmin((q) =>
      q(
        "insert into public.whatsapp_cloud_templates (organization_id, name, language, category, body) select $1, 'filler_' || g, 'he', 'utility', 'שלום' from generate_series(1, 100) g",
        [full],
      ),
    );
    expect(await seed(full)).toBe(0);
    expect(await asAdmin((q) => count(q, "select 1 from app.punch_card_whatsapp_draft_seeds where organization_id = $1", [full]))).toBe(0);
    // tried today: not again until tomorrow (or room)
    await asAdmin((q) => q("delete from public.whatsapp_cloud_templates where organization_id = $1 and name in ('filler_1', 'filler_2')", [full]));
    expect(await seed(full)).toBe(0);
    await again(full);
    expect(await seed(full)).toBe(2);
  });
});

describe("(777) א audio and video files, 25 MB at most", () => {
  let owner: U;
  let org: string, lead: string;
  const addFile = (type: string) =>
    asUser(owner.id, async (q) =>
      (
        await one<{ id: string; storage_path: string }>(
          q,
          "insert into public.files (organization_id, lead_id, name, mime_type, size_bytes) values ($1, $2, 'הקלטה', $3, 1) returning id, storage_path",
          [org, lead, type],
        )
      ),
    );
  const put = async (path: string, size: number, mimetype: string) => {
    await asUser(owner.id, (q) => q("insert into storage.objects (bucket_id, name) values ('record-files', $1)", [path]));
    await asAdmin((q) =>
      q("update storage.objects set metadata = jsonb_build_object('size', $2::bigint, 'mimetype', $3::text) where bucket_id = 'record-files' and name = $1", [path, size, mimetype]),
    );
  };
  const confirm = (fileId: string) =>
    asUser(owner.id, async (q) => (await one<{ r: Answer }>(q, "select public.confirm_file_upload($1, $2) as r", [org, fileId])).r);

  beforeAll(async () => {
    owner = await createUser("wa777-owner");
    org = await createOrg(owner.id, "עסק הקלטות");
    lead = await insertLead(owner.id, org, { full_name: "שולח הקלטה" });
  });

  it("the list and the bucket take sound and video; never SVG or HTML", async () => {
    const types = await asAdmin(async (q) => (await one<{ t: string[] }>(q, "select app.file_allowed_types() as t")).t);
    for (const t of ["audio/ogg", "audio/mpeg", "audio/mp4", "audio/aac", "audio/amr", "video/mp4", "video/3gpp"]) expect(types).toContain(t);
    expect(types).not.toContain("image/svg+xml");
    expect(types).not.toContain("text/html");
    const bucket = await asAdmin(async (q) => (await one<{ t: string[] }>(q, "select allowed_mime_types as t from storage.buckets where id = 'record-files'")).t);
    expect(bucket).toEqual(types);
  });

  it("a voice note up to 25 MB is confirmed; a video above it is refused", async () => {
    const voice = await addFile("audio/ogg");
    await put(voice.storage_path, 25 * 1024 * 1024, "audio/ogg");
    expect(await confirm(voice.id)).toMatchObject({ ok: true });
    const video = await addFile("video/mp4");
    await put(video.storage_path, 25 * 1024 * 1024 + 1, "video/mp4");
    expect(await confirm(video.id)).toEqual({ ok: false, reason: "size" });
  });
});

describe("(778) ב an opt-out from a number the business does not know", () => {
  let owner: U;
  let org: string, number: string;
  const msgId = () => `wamid.U778${next()}AAA=`;
  const from = () => `9725${String(40000000 + next()).slice(-8)}`;
  const inbound = (messages: unknown[]) =>
    asService(async (q) => (await one<{ r: Answer }>(q, "select public.whatsapp_inbound($1, $2, '[]') as r", [number, JSON.stringify(messages)])).r);
  const leadsOf = (e164: string) => asAdmin((q) => count(q, "select 1 from public.leads where organization_id = $1 and phone_e164 = $2", [org, e164]));
  const stored = (id: string) => asAdmin((q) => count(q, "select 1 from public.messages where provider_message_id = $1", [id]));
  const suppressed = (e164: string) =>
    asService(async (q) => (await one<{ s: boolean }>(q, "select app.consent_suppressed($1, 'whatsapp', $2) as s", [org, e164])).s);

  beforeAll(async () => {
    await asAdmin((q) => q("insert into app.settings (key, value) values ('consent_hash_key', $1) on conflict (key) do update set value = excluded.value", [KEY]));
    owner = await createUser("wa778-owner");
    org = await createOrg(owner.id, "עסק הסרה לא מוכר");
    number = String(320000000000 + next());
    await connect(owner, org, number);
  });

  it("records only the block: no lead, no message row, no intake", async () => {
    const sender = from();
    const id = msgId();
    const submissions = await asAdmin((q) => count(q, "select 1 from public.form_submissions where organization_id = $1", [org]));
    expect(await inbound([{ id, from: sender, type: "text", body: "הסר" }])).toMatchObject({ received: 0, optouts: 1, failed: 0, retry: 0 });
    expect(await leadsOf(`+${sender}`)).toBe(0);
    expect(await stored(id)).toBe(0);
    expect(await asAdmin((q) => count(q, "select 1 from public.form_submissions where organization_id = $1", [org]))).toBe(submissions);
    expect(await suppressed(`+${sender}`)).toBe(true);
    expect(
      await asAdmin((q) => count(q, "select 1 from public.consent_blocklist where organization_id = $1 and reason = 'whatsapp_reply' and removed_at is null", [org])),
    ).toBe(1);
    // Meta's "Stop promotions" button from another unknown number: the same
    const other = from();
    expect(await inbound([{ id: msgId(), from: other, type: "button", body: "Stop promotions" }])).toMatchObject({ optouts: 1, received: 0 });
    expect(await leadsOf(`+${other}`)).toBe(0);
    expect(await suppressed(`+${other}`)).toBe(true);
  });

  it("beside a closed lead: no new lead; an ordinary message still makes one; a known contact keeps the message", async () => {
    const sender = from();
    const closedStatus = await asAdmin(async (q) =>
      (await one<{ id: string }>(q, "select id from public.lead_statuses where organization_id = $1 and kind <> 'open' and kind <> 'converted' order by position limit 1", [org])).id,
    );
    const closed = await insertLead(owner.id, org, { full_name: "סגור", phone: `+${sender}` });
    await asAdmin((q) => q("update public.leads set status_id = $2 where id = $1", [closed, closedStatus]));
    expect(await inbound([{ id: msgId(), from: sender, type: "text", body: "STOP" }])).toMatchObject({ optouts: 1, received: 0 });
    expect(await leadsOf(`+${sender}`)).toBe(1);
    expect(await suppressed(`+${sender}`)).toBe(true);

    const stranger = from();
    expect(await inbound([{ id: msgId(), from: stranger, type: "text", body: "שלום, אשמח לפרטים" }])).toMatchObject({ received: 1, optouts: 0 });
    expect(await leadsOf(`+${stranger}`)).toBe(1);

    const known = from();
    await asUser(owner.id, (q) => q("insert into public.contacts (organization_id, first_name, phone) values ($1, 'מוכרת', $2)", [org, `+${known}`]));
    const id = msgId();
    expect(await inbound([{ id, from: known, type: "text", body: "הסר" }])).toMatchObject({ received: 1, optouts: 0 });
    expect(await stored(id)).toBe(1);
    expect(await suppressed(`+${known}`)).toBe(true);
  });

  it("a rate-limited opt-out from an unknown number is tried again, nothing stored", async () => {
    await asAdmin((q) =>
      q(
        "insert into app.whatsapp_optout_counts (organization_id, minute, n) values ($1, date_trunc('minute', now()), 600) on conflict (organization_id) do update set minute = excluded.minute, n = 600",
        [org],
      ),
    );
    const sender = from();
    expect(await inbound([{ id: msgId(), from: sender, type: "text", body: "הסר" }])).toMatchObject({ retry: 1, optouts: 0, received: 0 });
    expect(await leadsOf(`+${sender}`)).toBe(0);
    await asAdmin((q) => q("update app.whatsapp_optout_counts set n = 0 where organization_id = $1", [org]));
  });
});

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import envelopeFixture from "../unit/fixtures/marketing-envelope.json";
import {
  asAdmin,
  asService,
  asUser,
  closePool,
  createOrg,
  createUser,
  pgError,
  type Query,
} from "./helpers";

/**
 * HEB-07 part two (owner's answer (533) ב; migration _customer_locale_templates.sql): the messages the system sends to a
 * customer go in the customer's language. A server-chosen template whose locale is 'en' is taken first for a customer who
 * prefers English and never for anyone else; English DRAFT counterparts are seeded once a business has a customer who prefers
 * English; an English template's marketing envelope and the values the system writes in words are in English, and a Hebrew
 * template goes out exactly as before.
 */
const KEY = "test-consent-key";
const SITE = "https://mexuz.test";
type Answer = Record<string, unknown>;
type Claimed = { id: string; lease: string };

afterAll(closePool);

const one = async <T extends object>(
  q: Query,
  sql: string,
  params: unknown[] = [],
) => (await q<T>(sql, params)).rows[0];

const FEATURES = {
  sms: true,
  meeting_reminders: true,
  punch_cards: true,
  signatures: true,
  collection: true,
  documents: true,
  payments: true,
};
const allow = (org: string) =>
  asAdmin((q) =>
    q(
      "update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || $2::jsonb where organization_id = $1",
      [org, JSON.stringify(FEATURES)],
    ),
  );
const contact = (org: string, locale: string | null, phone = "050-1112233") =>
  asAdmin(
    async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.contacts (organization_id, first_name, phone, email, preferred_locale) values ($1, 'Dana', $2, 'dana@example.test', $3) returning id",
          [org, phone, locale],
        )
      ).id,
  );
const templates = (org: string) =>
  asAdmin(
    async (q) =>
      (
        await q<{
          id: string;
          name: string;
          channel: string;
          notice_kind: string | null;
          locale: string;
          wording_version: string | null;
          message_type: string;
        }>(
          "select id, name, channel, notice_kind, locale, wording_version, message_type from public.message_templates where organization_id = $1 and notice_kind is not null order by name",
          [org],
        )
      ).rows,
  );
const meetingPick = (org: string, c: string, notice = "meeting_confirm") =>
  asAdmin(
    async (q) =>
      (await one<{ id: string | null; channel: string | null }>(
        q,
        "select template_id as id, channel from app.meeting_customer_template($1, $2, null, $3)",
        [org, c, notice],
      )) ?? {
        id: null,
        channel: null,
      },
  );

describe("HEB-07 part two: message templates in the customer's language", () => {
  let owner: { id: string };
  // a new owner for each business (a person owns at most 5)
  const freshOrg = async (name: string) =>
    createOrg((await createUser("heb07t")).id, name);

  beforeAll(async () => {
    await asAdmin((q) =>
      q(
        "insert into app.settings (key, value) values ('consent_hash_key', $1) on conflict (key) do update set value = excluded.value",
        [KEY],
      ),
    );
    owner = await createUser("heb07t-owner");
  });
  beforeEach(() =>
    asAdmin((q) =>
      q(
        "update app.jobs set status = 'done', lease_id = null, locked_until = null where status in ('queued', 'failed', 'running')",
      ),
    ),
  );

  it("the rule: an English template only for a customer who prefers English", async () => {
    const rows = await asAdmin(
      async (q) =>
        (
          await q<{ t: string; c: string | null; ok: boolean }>(
            `select t, c, app.template_locale_ok(t, c) as ok
               from (values ('he', null), ('he', 'en'), ('en', 'en'), ('en', 'he'), ('en', null), ('ar', 'ar'), ('en', 'ar')) v(t, c)`,
          )
        ).rows,
    );
    // owner (678) ב (_customer_locale_strict_templates.sql): for an English customer only an English template counts
    expect(rows.map((r) => r.ok)).toEqual([
      true,
      false,
      true,
      false,
      false,
      true,
      false,
    ]);
  });

  it("puts the values the system writes in words into English, and leaves anything else as it is", async () => {
    const out = await asAdmin(
      async (q) =>
        (
          await one<{ r: Answer }>(
            q,
            "select app.message_values_english($1::jsonb) as r",
            [
              JSON.stringify({
                תאריך: "יום ראשון, 15 בנובמבר",
                תוקף: "3 במרץ 2027",
                "מועד תשלום": "בקרוב",
                כניסות: "נשארו 4 כניסות",
                מסמך: "חשבונית מס/קבלה 1203",
                "שם פרטי": "דנה",
                סכום: "1,200 ₪",
              }),
            ],
          )
        ).r,
    );
    expect(out).toEqual({
      תאריך: "Sunday, 15 November",
      תוקף: "3 March 2027",
      "מועד תשלום": "בקרוב",
      כניסות: "4 entries left",
      מסמך: "Tax invoice/receipt 1203",
      "שם פרטי": "דנה",
      סכום: "1,200 ₪",
    });
    const more = await asAdmin(async (q) =>
      (
        await q<{ r: Answer }>(
          "select app.message_values_english(jsonb_build_object('כניסות', v, 'מסמך', d)) as r from (values ('לא נשארו כניסות', 'הצעת מחיר Q-12'), ('נשארה כניסה אחת', 'חשבונית מס 7'), ('x', 'חשבונית מסויימת')) t(v, d)",
        )
      ).rows.map((r) => r.r),
    );
    expect(more).toEqual([
      { כניסות: "no entries left", מסמך: "Quote Q-12" },
      { כניסות: "1 entry left", מסמך: "Tax invoice 7" },
      { כניסות: "x", מסמך: "חשבונית מסויימת" },
    ]);
  });

  it("the SQL envelopes equal marketingEnvelope() on the shared fixture, Hebrew unchanged", async () => {
    for (const c of envelopeFixture.cases) {
      const en = c.locale === "en";
      const got = await asAdmin(async (q) =>
        c.channel === "email"
          ? one<{ subject: string; body: string }>(
              q,
              en
                ? "select app.email_marketing_subject_en($1) as subject, app.email_marketing_body_en($2) as body"
                : "select app.email_marketing_subject($1) as subject, app.email_marketing_body($2) as body",
              [c.subject, c.body],
            )
          : one<{ subject: null; body: string }>(
              q,
              en
                ? "select null as subject, app.sms_marketing_envelope_en($1) as body"
                : "select null as subject, app.sms_marketing_envelope($1) as body",
              [c.body],
            ),
      );
      expect(got, c.name).toEqual(c.expected);
    }
  });

  it("seeds English counterparts only once the business has a customer who prefers English, once each, sendable", async () => {
    const org = await freshOrg("עסק דו לשוני");
    await allow(org);
    await asAdmin((q) =>
      q("select app.seed_meeting_customer_templates($1)", [org]),
    );
    const hebrew = await templates(org);
    expect(hebrew).toHaveLength(8);
    // a customer who prefers Arabic changes nothing
    await contact(org, "ar");
    expect(await templates(org)).toHaveLength(8);
    // the first English customer: one English counterpart per Hebrew marked template
    await contact(org, "en");
    const all = await templates(org);
    const english = all.filter((t) => t.locale === "en");
    expect(english).toHaveLength(8);
    expect(
      new Set(english.map((t) => `${t.notice_kind}:${t.channel}`)),
    ).toEqual(new Set(hebrew.map((t) => `${t.notice_kind}:${t.channel}`)));
    expect(
      english.every(
        (t) =>
          t.wording_version === "en-draft-1" &&
          t.message_type === "meeting_reminder",
      ),
    ).toBe(true);
    for (const t of english) {
      const problem = await asAdmin(
        async (q) =>
          (
            await one<{ p: string | null }>(
              q,
              "select app.message_template_sendable($1, $2) as p",
              [org, t.id],
            )
          ).p,
      );
      expect(problem, t.name).toBeNull();
    }
    // another English customer seeds nothing more
    await contact(org, "en", "050-1112299");
    expect(await templates(org)).toHaveLength(16);
  });

  it("every English text passes the template rules of its kind (seeded for every Hebrew kind)", async () => {
    const allKinds = await asAdmin(
      async (q) =>
        (
          await q<{
            notice_kind: string;
            channel: string;
            message_type: string;
          }>(
            "select notice_kind, channel, message_type from app.english_notice_texts() order by n",
          )
        ).rows,
    );
    // three businesses, so each stays under the English seed's 40-template room with both languages (since the NPS survey's
    // rows 31 and 32, two businesses no longer fit)
    for (const kinds of [allKinds.slice(0, 12), allKinds.slice(12, 22), allKinds.slice(22)]) {
      const org = await freshOrg("עסק כל הסוגים");
      await allow(org);
      await contact(org, "en");
      // a Hebrew marked template of each kind and channel, as a seed would make it; the English counterpart follows at once
      for (const k of kinds) {
        await asAdmin((q) =>
          q(
            "insert into public.message_templates (organization_id, name, channel, message_type, subject, body, notice_kind) values ($1, $2, $3, $4, $5, $6, $7)",
            [
              org,
              `he-${k.notice_kind}-${k.channel}`,
              k.channel,
              k.message_type,
              k.channel === "email" ? "נושא" : null,
              k.notice_kind === "document_link"
                ? "המסמך: {קישור למסמך}"
                : "שלום {שם פרטי}",
              k.notice_kind,
            ],
          ),
        );
      }
      const english = (await templates(org)).filter((t) => t.locale === "en");
      expect(english).toHaveLength(kinds.length);
      for (const t of english) {
        const problem = await asAdmin(
          async (q) =>
            (
              await one<{ p: string | null }>(
                q,
                "select app.message_template_sendable($1, $2) as p",
                [org, t.id],
              )
            ).p,
        );
        expect(problem, t.name).toBeNull();
      }
    }
  });

  it("an English customer gets the English template, a Hebrew or Arabic one the Hebrew; a deleted English one is not brought back", async () => {
    const org = await freshOrg("עסק בוחר שפה");
    await allow(org);
    await asAdmin((q) =>
      q("select app.seed_meeting_customer_templates($1)", [org]),
    );
    const en = await contact(org, "en");
    const he = await contact(org, null, "050-1112200");
    const ar = await contact(org, "ar", "050-1112201");
    const all = await templates(org);
    const id = (locale: string, channel: string) =>
      all.find(
        (t) =>
          t.locale === locale &&
          t.channel === channel &&
          t.notice_kind === "meeting_confirm",
      )!.id;
    // no SMS balance: email is the channel
    expect(await meetingPick(org, en)).toEqual({
      id: id("en", "email"),
      channel: "email",
    });
    expect(await meetingPick(org, he)).toEqual({
      id: id("he", "email"),
      channel: "email",
    });
    expect(await meetingPick(org, ar)).toEqual({
      id: id("he", "email"),
      channel: "email",
    });
    // the same through the other choosers that read a contact (punch card has SMS only; signature by email)
    const sig = (c: string) =>
      asAdmin(
        async (q) =>
          (
            await one<{ id: string }>(
              q,
              "select template_id as id from app.signature_customer_template($1, $2, null)",
              [org, c],
            )
          )?.id ?? null,
      );
    await asAdmin((q) =>
      q("select app.seed_signature_reminder_templates($1)", [org]),
    );
    const sigs = await templates(org);
    expect(
      (await sig(en)) ===
        sigs.find(
          (t) =>
            t.notice_kind === "signature_reminder" &&
            t.channel === "email" &&
            t.locale === "en",
        )!.id,
    ).toBe(true);
    expect(
      (await sig(he)) ===
        sigs.find(
          (t) =>
            t.notice_kind === "signature_reminder" &&
            t.channel === "email" &&
            t.locale === "he",
        )!.id,
    ).toBe(true);

    // the English one switched off, then deleted: owner (678) ב, the English customer gets no Hebrew template (nothing chosen)
    await asAdmin((q) =>
      q("update public.message_templates set is_active = false where id = $1", [
        id("en", "email"),
      ]),
    );
    expect(await meetingPick(org, en)).toEqual({
      id: null,
      channel: null,
    });
    await asAdmin((q) =>
      q("delete from public.message_templates where id = $1", [
        id("en", "email"),
      ]),
    );
    expect(await meetingPick(org, en)).toEqual({
      id: null,
      channel: null,
    });
    // a new English customer, or seeding again, never brings it back
    await contact(org, "en", "050-1112202");
    await asAdmin((q) =>
      q("select app.seed_english_notice_templates($1)", [org]),
    );
    const after = await templates(org);
    expect(
      after.some(
        (t) =>
          t.locale === "en" &&
          t.channel === "email" &&
          t.notice_kind === "meeting_confirm",
      ),
    ).toBe(false);
    // a Hebrew customer never gets an English template, even when it is the only one on the channel
    await asAdmin((q) =>
      q("update public.message_templates set is_active = false where id = $1", [
        id("he", "email"),
      ]),
    );
    expect((await meetingPick(org, he)).id).toBeNull();
  });

  it("the document link template follows the customer's language; with no customer it is Hebrew", async () => {
    const org = await freshOrg("עסק מסמכים");
    await allow(org);
    const en = await contact(org, "en");
    const he = await contact(org, "he", "050-1112203");
    const pick = (c: string | null) =>
      asAdmin(
        async (q) =>
          (
            await one<{ id: string | null }>(
              q,
              "select app.document_message_template_for($1, 'email', $2) as id",
              [org, c],
            )
          ).id,
      );
    const hebrewId = await pick(he);
    // the seed ran inside the pick; its English counterpart follows at once
    const english = (await templates(org)).find(
      (t) =>
        t.notice_kind === "document_link" &&
        t.channel === "email" &&
        t.locale === "en",
    );
    expect(english).toBeDefined();
    expect(await pick(en)).toBe(english!.id);
    expect(await pick(he)).toBe(hebrewId);
    expect(await pick(null)).toBe(hebrewId);
    expect(
      await asAdmin(
        async (q) =>
          (
            await one<{ id: string }>(
              q,
              "select app.document_message_template($1, 'email') as id",
              [org],
            )
          ).id,
      ),
    ).toBe(hebrewId);
  });

  it("never seeds past the 50-template cap", async () => {
    const org = await freshOrg("עסק מלא");
    await allow(org);
    await asAdmin((q) =>
      q("select app.seed_meeting_customer_templates($1)", [org]),
    );
    const total = (o: string) =>
      asAdmin(
        async (q) =>
          (
            await one<{ n: number }>(
              q,
              "select count(*)::int as n from public.message_templates where organization_id = $1",
              [o],
            )
          ).n,
      );
    const have = await total(org);
    await asAdmin(async (q) => {
      for (let i = have; i < 50; i += 1) {
        await q(
          "insert into public.message_templates (organization_id, name, channel, message_type, body) values ($1, $2, 'sms', 'marketing', 'x')",
          [org, `fill-${i}`],
        );
      }
    });
    await contact(org, "en");
    const after = await templates(org);
    expect(await total(org)).toBe(50);
    expect(after.some((t) => t.locale === "en")).toBe(false);
  });

  it("review 2: every path stops at 40 templates, so 10 places stay for the Hebrew seeders and the owner", async () => {
    const org = await freshOrg("עסק כמעט מלא");
    await allow(org);
    await asAdmin((q) =>
      q("select app.seed_meeting_customer_templates($1)", [org]),
    );
    const total = () =>
      asAdmin(
        async (q) =>
          (
            await one<{ n: number }>(
              q,
              "select count(*)::int as n from public.message_templates where organization_id = $1",
              [org],
            )
          ).n,
      );
    const have = await total();
    // three short of 40: an English lead from a public form seeds three counterparts and stops
    await asAdmin(async (q) => {
      for (let i = have; i < 37; i += 1) {
        await q(
          "insert into public.message_templates (organization_id, name, channel, message_type, body) values ($1, $2, 'sms', 'marketing', 'x')",
          [org, `fill-${i}`],
        );
      }
    });
    await asAdmin(async (q) => {
      const status = (
        await one<{ id: string }>(
          q,
          "select id from public.lead_statuses where organization_id = $1 order by position limit 1",
          [org],
        )
      ).id;
      await q(
        "insert into public.leads (organization_id, full_name, status_id, preferred_locale) values ($1, 'Form lead', $2, 'en')",
        [org, status],
      );
    });
    expect(await total()).toBe(40);
    expect(
      (await templates(org)).filter((t) => t.locale === "en"),
    ).toHaveLength(3);
  });

  it("review 5: a business that cannot write gets no English templates", async () => {
    const org = await freshOrg("עסק לקריאה בלבד");
    await allow(org);
    await asAdmin((q) =>
      q("select app.seed_meeting_customer_templates($1)", [org]),
    );
    await contact(org, "he");
    await asAdmin((q) =>
      q("update public.organizations set status = 'read_only' where id = $1", [
        org,
      ]),
    );
    await contact(org, "en", "050-1112290");
    expect((await templates(org)).some((t) => t.locale === "en")).toBe(false);
    expect(
      await asAdmin(
        async (q) =>
          (
            await one<{ n: number }>(
              q,
              "select app.seed_english_notice_templates($1, null, null, true) as n",
              [org],
            )
          ).n,
      ),
    ).toBe(0);
  });

  it("review 3: a person cannot change the language of a template the system chooses; the server can", async () => {
    const ownerB = await createUser("heb07t-locale");
    const org = await createOrg(ownerB.id, "עסק שפת תבנית");
    await allow(org);
    await asAdmin((q) =>
      q("select app.seed_meeting_customer_templates($1)", [org]),
    );
    const notice = (await templates(org))[0].id;
    const plain = await asAdmin(
      async (q) =>
        (
          await one<{ id: string }>(
            q,
            "insert into public.message_templates (organization_id, name, channel, message_type, body) values ($1, 'plain', 'sms', 'marketing', 'x') returning id",
            [org],
          )
        ).id,
    );
    const refused = await pgError(
      asUser(ownerB.id, (q) =>
        q("update public.message_templates set locale = 'en' where id = $1", [
          notice,
        ]),
      ),
    );
    expect(refused.hint).toBe("message_template:notice_locale");
    // the same language, with another change (the switch), saves as before
    await asUser(ownerB.id, (q) =>
      q(
        "update public.message_templates set locale = 'he', is_active = false where id = $1",
        [notice],
      ),
    );
    // an ordinary template's language is the person's to choose
    await asUser(ownerB.id, (q) =>
      q("update public.message_templates set locale = 'en' where id = $1", [
        plain,
      ]),
    );
    // the server's own write is not judged
    await asAdmin((q) =>
      q("update public.message_templates set locale = 'en' where id = $1", [
        notice,
      ]),
    );
    expect(
      await asAdmin(
        async (q) =>
          (
            await one<{ l: string }>(
              q,
              "select locale as l from public.message_templates where id = $1",
              [notice],
            )
          ).l,
      ),
    ).toBe("en");
  });

  describe("the SMS composer", () => {
    let org: string;
    const prepared = async (payload: Answer): Promise<Claimed> => {
      const id = await asAdmin(
        async (q) =>
          (
            await one<{ id: string }>(
              q,
              "select app.enqueue_job($1, 'message.send', $2::jsonb, null) as id",
              [org, JSON.stringify(payload)],
            )
          ).id,
      );
      const rows = await asService(
        async (q) =>
          (
            await one<{ r: Claimed[] }>(
              q,
              "select public.claim_jobs(array['message.send'], 100) as r",
            )
          ).r,
      );
      const job = rows.find((r) => r.id === id);
      expect(job, "claimed").toBeDefined();
      await asAdmin((q) =>
        q(
          "update app.jobs set send_checked_lease = lease_id, usage_counted = true where id = $1",
          [id],
        ),
      );
      return job as Claimed;
    };
    const compose = (job: Claimed) =>
      asService(
        async (q) =>
          (
            await one<{ r: Answer }>(
              q,
              "select public.sms_job_compose($1, $2, $3) as r",
              [job.id, job.lease, SITE],
            )
          ).r,
      );
    const template = (type: string, body: string, locale: string) =>
      asAdmin(
        async (q) =>
          (
            await one<{ id: string }>(
              q,
              "insert into public.message_templates (organization_id, name, channel, message_type, body, locale) values ($1, $2, 'sms', $3, $4, $5) returning id",
              [
                org,
                `t-${Math.random().toString(36).slice(2, 10)}`,
                type,
                body,
                locale,
              ],
            )
          ).id,
      );
    const granted = (c: string) =>
      asAdmin((q) =>
        q(
          "insert into public.consents (organization_id, contact_id, channel, state, source, method) values ($1, $2, 'sms', 'granted', 'manual', 'בשיחה')",
          [org, c],
        ),
      );

    beforeAll(async () => {
      org = await createOrg(owner.id, "עסק הרכבה דו לשוני");
      await allow(org);
      await asAdmin(async (q) => {
        await q(
          "update public.organizations set phone = '03-5550000' where id = $1",
          [org],
        );
        await q(
          "insert into public.org_document_settings (organization_id, address_line, city) values ($1, 'הרצל 1', 'תל אביב') on conflict (organization_id) do update set address_line = excluded.address_line, city = excluded.city",
          [org],
        );
        await q(
          "select app.sms_balance_move($1, 'grant', 300, null, 300, null, null)",
          [org],
        );
      });
    });

    // owner (684) ב (_marketing_envelope_customer_locale.sql): the envelope follows the CUSTOMER's language, whatever the
    // template's; the template's own text and its values are untouched (the whole text is compared, the link's token masked)
    const SENDER = "עסק הרכבה דו לשוני · 03-5550000 · הרצל 1, תל אביב";
    const UNSUB = "https://mexuz.test/f/unsub/TOKEN";
    const smsTo = async (c: string, t: string) => {
      const answer = await compose(
        await prepared({
          channel: "sms",
          message_type: "marketing",
          template_id: t,
          contact_id: c,
          sent_by_user_id: owner.id,
        }),
      );
      return String(answer.text).replace(/\/f\/unsub\/[A-Za-z0-9_-]{64}$/, "/f/unsub/TOKEN");
    };

    it("an English customer gets the envelope in English, with an English or a Hebrew template (684 ב)", async () => {
      const c = await contact(org, "en", "052-2220011");
      await granted(c);
      const en = await template(
        "marketing",
        "Hello {שם פרטי}, something new.",
        "en",
      );
      expect(await smsTo(c, en)).toBe(
        `פרסומת | Advertisement: Hello Dana, something new.\n\n${SENDER}\nTo unsubscribe: ${UNSUB}`,
      );
      const he = await template("marketing", "שלום {שם פרטי}, יש חדש.", "he");
      expect(await smsTo(c, he)).toBe(
        `פרסומת | Advertisement: שלום Dana, יש חדש.\n\n${SENDER}\nTo unsubscribe: ${UNSUB}`,
      );
    });

    it("a Hebrew customer gets the Hebrew envelope, also with an English template (684 ב); a Hebrew template as before", async () => {
      const c = await contact(org, "he", "052-2220013");
      await granted(c);
      const en = await template(
        "marketing",
        "Hello {שם פרטי}, something new.",
        "en",
      );
      expect(await smsTo(c, en)).toBe(
        `פרסומת: Hello Dana, something new.\n\n${SENDER}\nלהסרה מרשימת התפוצה: ${UNSUB}`,
      );
      const he = await template("marketing", "שלום {שם פרטי}, יש חדש.", "he");
      expect(await smsTo(c, he)).toBe(`פרסומת: שלום Dana, יש חדש.\n\n${SENDER}\nלהסרה מרשימת התפוצה: ${UNSUB}`);
      // no preference at all is Hebrew too
      const none = await contact(org, null, "052-2220014");
      await granted(none);
      expect(await smsTo(none, en)).toBe(
        `פרסומת: Hello Dana, something new.\n\n${SENDER}\nלהסרה מרשימת התפוצה: ${UNSUB}`,
      );
    });

    it("the email composer: an English marketing email gets the subject and envelope in English", async () => {
      const c = await contact(org, "en", "052-2220012");
      await asAdmin((q) =>
        q(
          "insert into public.consents (organization_id, contact_id, channel, state, source, method) values ($1, $2, 'email', 'granted', 'manual', 'בשיחה')",
          [org, c],
        ),
      );
      const t = await asAdmin(
        async (q) =>
          (
            await one<{ id: string }>(
              q,
              "insert into public.message_templates (organization_id, name, channel, message_type, subject, body, locale) values ($1, 'english email', 'email', 'marketing', 'News, {שם פרטי}', 'Hello {שם פרטי}, something new.', 'en') returning id",
              [org],
            )
          ).id,
      );
      const job = await prepared({
        channel: "email",
        message_type: "marketing",
        template_id: t,
        contact_id: c,
      });
      const answer = await asService(
        async (q) =>
          (
            await one<{ r: Answer }>(
              q,
              "select public.email_job_compose($1, $2, $3) as r",
              [job.id, job.lease, SITE],
            )
          ).r,
      );
      expect(answer.subject).toBe("פרסומת | Advertisement: News, Dana");
      expect(String(answer.text)).toMatch(
        /^Hello Dana, something new\.\n\nעסק הרכבה דו לשוני · 03-5550000 · הרצל 1, תל אביב\nTo unsubscribe: https:\/\/mexuz\.test\/f\/unsub\/[A-Za-z0-9_-]{64}$/,
      );
    });

    // email helpers (684 ב): a marketing email template, a composed email (the unsubscribe token masked), a person with an
    // email grant
    const emailTemplate = (subject: string, body: string, locale: string) =>
      asAdmin(
        async (q) =>
          (
            await one<{ id: string }>(
              q,
              "insert into public.message_templates (organization_id, name, channel, message_type, subject, body, locale) values ($1, $2, 'email', 'marketing', $3, $4, $5) returning id",
              [org, `e-${Math.random().toString(36).slice(2, 10)}`, subject, body, locale],
            )
          ).id,
      );
    const masked = (text: unknown) => String(text).replace(/\/f\/unsub\/[A-Za-z0-9_-]{64}$/, "/f/unsub/TOKEN");
    const emailCompose = async (payload: Answer) => {
      const job = await prepared({ channel: "email", message_type: "marketing", ...payload });
      const answer = await asService(
        async (q) =>
          (await one<{ r: Answer }>(q, "select public.email_job_compose($1, $2, $3) as r", [job.id, job.lease, SITE])).r,
      );
      return { subject: answer.subject, text: masked(answer.text) };
    };
    const emailTo = (c: string, t: string) => emailCompose({ template_id: t, contact_id: c });
    const withEmailGrant = async (locale: string | null, phone: string) => {
      const c = await contact(org, locale, phone);
      await asAdmin((q) =>
        q(
          "insert into public.consents (organization_id, contact_id, channel, state, source, method) values ($1, $2, 'email', 'granted', 'manual', 'בשיחה')",
          [org, c],
        ),
      );
      return c;
    };
    // a lead with a preference, an email and a phone, granted on email and SMS (the composers' v_lead path)
    const grantedLead = (locale: string | null, phone: string) =>
      asAdmin(async (q) => {
        const status = (
          await one<{ id: string }>(
            q,
            "select id from public.lead_statuses where organization_id = $1 order by position limit 1",
            [org],
          )
        ).id;
        const lead = (
          await one<{ id: string }>(
            q,
            "insert into public.leads (organization_id, full_name, status_id, phone, email, preferred_locale) values ($1, 'Dana Levi', $2, $3, 'dana@example.test', $4) returning id",
            [org, status, phone, locale],
          )
        ).id;
        for (const channel of ["email", "sms"]) {
          await q(
            "insert into public.consents (organization_id, lead_id, channel, state, source, method) values ($1, $2, $3, 'granted', 'manual', 'בשיחה')",
            [org, lead, channel],
          );
        }
        return lead;
      });

    it("the email composer follows the customer's language too (684 ב): English customer + Hebrew template, Hebrew customer + English template", async () => {
      const english = await withEmailGrant("en", "052-2220015");
      const hebrew = await withEmailGrant("he", "052-2220016");
      const he = await emailTemplate("חדש, {שם פרטי}", "שלום {שם פרטי}, יש חדש.", "he");
      const en = await emailTemplate("News, {שם פרטי}", "Hello {שם פרטי}, something new.", "en");
      expect(await emailTo(english, he)).toEqual({
        subject: "פרסומת | Advertisement: חדש, Dana",
        text: `שלום Dana, יש חדש.\n\n${SENDER}\nTo unsubscribe: ${UNSUB}`,
      });
      expect(await emailTo(hebrew, en)).toEqual({
        subject: "פרסומת: News, Dana",
        text: `Hello Dana, something new.\n\n${SENDER}\nלהסרה מרשימת התפוצה: ${UNSUB}`,
      });
      expect(await emailTo(hebrew, he)).toEqual({
        subject: "פרסומת: חדש, Dana",
        text: `שלום Dana, יש חדש.\n\n${SENDER}\nלהסרה מרשימת התפוצה: ${UNSUB}`,
      });
    });

    it("an English LEAD gets the English envelope with a Hebrew template, on SMS and email (684 ב, the v_lead path)", async () => {
      const lead = await grantedLead("en", "052-2220017");
      const smsHe = await template("marketing", "שלום {שם פרטי}, יש חדש.", "he");
      const sms = await compose(
        await prepared({ channel: "sms", message_type: "marketing", template_id: smsHe, lead_id: lead, sent_by_user_id: owner.id }),
      );
      expect(masked(sms.text)).toBe(`פרסומת | Advertisement: שלום Dana, יש חדש.\n\n${SENDER}\nTo unsubscribe: ${UNSUB}`);
      const he = await emailTemplate("חדש, {שם פרטי}", "שלום {שם פרטי}, יש חדש.", "he");
      expect(await emailCompose({ template_id: he, lead_id: lead })).toEqual({
        subject: "פרסומת | Advertisement: חדש, Dana",
        text: `שלום Dana, יש חדש.\n\n${SENDER}\nTo unsubscribe: ${UNSUB}`,
      });
      // a lead with no preference, the same template: the Hebrew envelope
      const hebrewLead = await grantedLead(null, "052-2220018");
      expect(await emailCompose({ template_id: he, lead_id: hebrewLead })).toEqual({
        subject: "פרסומת: חדש, Dana",
        text: `שלום Dana, יש חדש.\n\n${SENDER}\nלהסרה מרשימת התפוצה: ${UNSUB}`,
      });
    });

    it("a deal's email follows the language of the deal's contact (684 ב)", async () => {
      const { pipeline, stage } = await asAdmin(async (q) => {
        const p = (
          await one<{ id: string }>(q, "select id from public.pipelines where organization_id = $1 order by position limit 1", [org])
        ).id;
        const st = (
          await one<{ id: string }>(
            q,
            "select id from public.stages where organization_id = $1 and pipeline_id = $2 order by position limit 1",
            [org, p],
          )
        ).id;
        return { pipeline: p, stage: st };
      });
      const dealOf = (c: string) =>
        asAdmin(
          async (q) =>
            (
              await one<{ id: string }>(
                q,
                "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id, owner_id) values ($1, 'עסקה', $2, $3, $4, $5) returning id",
                [org, pipeline, stage, c, owner.id],
              )
            ).id,
        );
      const english = await withEmailGrant("en", "052-2220019");
      const hebrew = await withEmailGrant("he", "052-2220020");
      const he = await emailTemplate("חדש, {שם פרטי}", "שלום {שם פרטי}, יש חדש.", "he");
      const en = await emailTemplate("News, {שם פרטי}", "Hello {שם פרטי}, something new.", "en");
      expect(await emailCompose({ template_id: he, contact_id: english, deal_id: await dealOf(english) })).toEqual({
        subject: "פרסומת | Advertisement: חדש, Dana",
        text: `שלום Dana, יש חדש.\n\n${SENDER}\nTo unsubscribe: ${UNSUB}`,
      });
      expect(await emailCompose({ template_id: en, contact_id: hebrew, deal_id: await dealOf(hebrew) })).toEqual({
        subject: "פרסומת: News, Dana",
        text: `Hello Dana, something new.\n\n${SENDER}\nלהסרה מרשימת התפוצה: ${UNSUB}`,
      });
    });
  });
});

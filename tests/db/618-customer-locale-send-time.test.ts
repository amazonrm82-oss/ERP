import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser, defaultPipeline, insertLead, type Query } from "./helpers";

/**
 * HEB-07, wave 4 completion item 16 (migration _customer_locale_send_time.sql):
 * (a) a message the system sends itself goes in the customer's language AT SEND TIME: the composers replace a template with a
 *     system mark (notice_kind) that is no longer in the customer's language by the business's equivalent marked template of
 *     that language; with none, the queued template is kept. A template without a mark is never swapped.
 * (b) a remake of a stored PDF with no kept language follows the document's customer's language (the customer pages' rule),
 *     never a plain Hebrew.
 */
const KEY = "test-consent-key";
const SITE = "https://mexuz.test";

type Claimed = { id: string; lease: string };
type Answer = Record<string, unknown>;
type U = { id: string; email: string };

afterAll(closePool);

const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];

const FEATURES = { instant_reply: true, meeting_reminders: true, quotes: true, orders: true };

const template = (
  org: string,
  fields: { type: string; body: string; subject?: string; notice?: string | null; locale?: string; channel?: string },
) =>
  asAdmin(
    async (q) =>
      (
        await one<{ id: string }>(
          q,
          `insert into public.message_templates (organization_id, name, channel, message_type, subject, body, notice_kind, locale)
           values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
          [
            org,
            `t-${Math.random().toString(36).slice(2, 10)}`,
            fields.channel ?? "email",
            fields.type,
            (fields.channel ?? "email") === "email" ? (fields.subject ?? "שלום") : null,
            fields.body,
            fields.notice ?? null,
            fields.locale ?? "he",
          ],
        )
      ).id,
  );

const prepared = async (org: string, payload: Answer): Promise<Claimed> => {
  const id = await asAdmin(
    async (q) => (await one<{ id: string }>(q, "select app.enqueue_job($1, 'message.send', $2::jsonb, null) as id", [org, JSON.stringify(payload)])).id,
  );
  const rows = await asService(async (q) => (await one<{ r: Claimed[] }>(q, "select public.claim_jobs(array['message.send'], 100) as r")).r);
  const job = rows.find((r) => r.id === id);
  expect(job, "claimed").toBeDefined();
  await asAdmin((q) => q("update app.jobs set send_checked_lease = lease_id, usage_counted = true where id = $1", [id]));
  return job as Claimed;
};
const compose = (job: Claimed) =>
  asService(async (q) => (await one<{ r: Answer }>(q, "select public.email_job_compose($1, $2, $3) as r", [job.id, job.lease, SITE])).r);

describe("HEB-07: the customer's language at send time", () => {
  let owner: U;
  let org: string;

  beforeAll(async () => {
    await asAdmin((q) =>
      q("insert into app.settings (key, value) values ('consent_hash_key', $1) on conflict (key) do update set value = excluded.value", [KEY]),
    );
    owner = await createUser("lst-owner");
    org = await createOrg(owner.id, "עסק השפה בשליחה");
    await asAdmin((q) =>
      q(
        "update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || $2::jsonb where organization_id = $1",
        [org, JSON.stringify(FEATURES)],
      ),
    );
  });
  beforeEach(() =>
    asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null where status in ('queued', 'failed', 'running')")),
  );

  // an instant reply to a web form (a system-marked template): the lead, its submission and the queued row
  const instantReply = async () => {
    const lead = await insertLead(owner.id, org, { full_name: "Dana", email: "dana@example.test", owner_id: owner.id });
    const form = await asAdmin(
      async (q) => (await one<{ id: string }>(q, "insert into public.forms (organization_id, name, instant_reply) values ($1, 'טופס', true) returning id", [org])).id,
    );
    const submission = await asAdmin(
      async (q) =>
        (
          await one<{ id: string }>(
            q,
            "insert into public.form_submissions (organization_id, form_id, status, lead_id, payload) values ($1, $2, 'accepted', $3, $4) returning id",
            [org, form, lead, { email: "dana@example.test" }],
          )
        ).id,
    );
    const queue = async (templateId: string) => {
      const job = await prepared(org, {
        channel: "email",
        message_type: "instant_reply",
        template_id: templateId,
        lead_id: lead,
        form_submission_id: submission,
        event_at: "2030-01-01T10:30:00Z",
      });
      await asAdmin((q) =>
        q(
          `insert into app.instant_replies (submission_id, organization_id, form_id, outcome, job_id) values ($1, $2, $3, 'queued', $4)
           on conflict (submission_id) do update set job_id = excluded.job_id`,
          [submission, org, form, job.id],
        ),
      );
      return job;
    };
    return { lead, queue };
  };
  const setLocale = (lead: string, locale: string | null) =>
    asAdmin((q) => q("update public.leads set preferred_locale = $2 where id = $1", [lead, locale]));
  // only the test's own templates of the mark stay active (the English seeding may add its own counterparts)
  const onlyThese = (ids: string[]) =>
    asAdmin((q) =>
      q("update public.message_templates set is_active = false where organization_id = $1 and notice_kind is not null and not (id = any ($2::uuid[]))", [
        org,
        ids,
      ]),
    );

  it("a customer who changed language between the queue and the send gets the equivalent marked template", async () => {
    const he = await template(org, { type: "instant_reply", notice: "instant_reply_open", subject: "קיבלנו", body: "{שם פרטי}, קיבלנו את הפנייה." });
    const en = await template(org, {
      type: "instant_reply",
      notice: "instant_reply_open",
      subject: "Received",
      body: "{שם פרטי}, we got your message.",
      locale: "en",
    });
    const { lead, queue } = await instantReply();
    await onlyThese([he, en]);
    // queued in Hebrew, the customer now prefers English: the English template goes
    let job = await queue(he);
    await setLocale(lead, "en");
    await onlyThese([he, en]);
    let answer = await compose(job);
    expect(answer.text).toBe("Dana, we got your message.");
    expect(answer.subject).toBe("Received");
    // queued in English, the customer is Hebrew again: the Hebrew template goes
    job = await queue(en);
    await setLocale(lead, null);
    answer = await compose(job);
    expect(answer.text).toBe("Dana, קיבלנו את הפנייה.");
    // no equivalent of the current language (the English one switched off): the queued template is kept
    job = await queue(he);
    await setLocale(lead, "en");
    await asAdmin((q) => q("update public.message_templates set is_active = false where id = $1", [en]));
    answer = await compose(job);
    expect(answer.text).toBe("Dana, קיבלנו את הפנייה.");
    // an unchanged language sends the queued template as before
    await asAdmin((q) => q("update public.message_templates set is_active = true where id = $1", [en]));
    job = await queue(en);
    expect((await compose(job)).text).toBe("Dana, we got your message.");
  });

  it("the equivalent: same mark, channel and type, active, sendable, holding every link field; never for an unmarked template", async () => {
    const pick = (templateId: string, locale: string) =>
      asAdmin(
        async (q) =>
          (
            await one<{ id: string }>(
              q,
              "select (app.message_template_for_locale($1, t, $3)).id as id from public.message_templates t where t.id = $2",
              [org, templateId, locale],
            )
          ).id,
      );
    const he = await template(org, { type: "meeting_reminder", notice: "meeting_day", body: "תזכורת: {תאריך} ב-{שעה}. לשינוי: {קישור}" });
    const noLink = await template(org, { type: "meeting_reminder", notice: "meeting_day", body: "Reminder: {תאריך} at {שעה}.", locale: "en" });
    await onlyThese([he, noLink]);
    // the English one lacks the link field the queued one holds: kept
    expect(await pick(he, "en")).toBe(he);
    const withLink = await template(org, { type: "meeting_reminder", notice: "meeting_day", body: "Reminder: {תאריך} at {שעה}. To change: {קישור}", locale: "en" });
    expect(await pick(he, "en")).toBe(withLink);
    // another mark, another channel or another type is never an equivalent
    const otherMark = await template(org, { type: "meeting_reminder", notice: "meeting_hour", body: "Soon: {שעה}. {קישור}", locale: "en" });
    expect(await pick(otherMark, "he")).toBe(otherMark);
    const sms = await template(org, { type: "meeting_reminder", notice: "meeting_day", channel: "sms", body: "תזכורת: {תאריך} {קישור}" });
    // (the only active marked templates now: the English email ones above and this Hebrew SMS one)
    await onlyThese([he, noLink, withLink, otherMark, sms]);
    expect(await pick(sms, "en")).toBe(sms);
    // already in the customer's language: unchanged; Arabic and no preference read as Hebrew
    expect(await pick(he, "he")).toBe(he);
    expect(await pick(withLink, "en")).toBe(withLink);
    // a person's own template (no mark) is never swapped, even with a marked one of the language
    const plain = await template(org, { type: "marketing", body: "שלום {שם פרטי}" });
    await template(org, { type: "marketing", body: "Hello {שם פרטי}", locale: "en" });
    expect(await pick(plain, "en")).toBe(plain);
    // another business's template is never taken
    const other = await createOrg((await createUser("lst-other")).id, "עסק אחר");
    expect(
      await asAdmin(
        async (q) =>
          (
            await one<{ id: string }>(
              q,
              "select (app.message_template_for_locale($1, t, 'en')).id as id from public.message_templates t where t.id = $2",
              [other, he],
            )
          ).id,
      ),
    ).toBe(he);
    // no role may call it
    for (const role of ["anon", "authenticated", "service_role"]) {
      const ok = await asAdmin(
        async (q) =>
          (
            await one<{ ok: boolean }>(
              q,
              "select has_function_privilege($1, 'app.message_template_for_locale(uuid, public.message_templates, text)', 'execute') as ok",
              [role],
            )
          ).ok,
      );
      expect(ok, role).toBe(false);
    }
  });
});

describe("HEB-07 review M1 and L1: the equivalent's link fields and the queued template's state", () => {
  let owner: U;
  let org: string;
  const pick = (templateId: string, locale: string) =>
    asAdmin(
      async (q) =>
        (
          await one<{ id: string }>(
            q,
            "select (app.message_template_for_locale($1, t, $3)).id as id from public.message_templates t where t.id = $2",
            [org, templateId, locale],
          )
        ).id,
    );
  beforeAll(async () => {
    owner = await createUser("lst-m1-owner");
    org = await createOrg(owner.id, "עסק קישורים");
  });

  it("a replacement with a link field the queued one lacks, or in another place, is never taken", async () => {
    // queued without {קישור}, the English one with it: kept (public.meeting_reminder_link would refuse a link field the queued
    // template never held)
    const noLink = await template(org, { type: "meeting_reminder", notice: "meeting_day", body: "תזכורת: {תאריך} ב-{שעה}." });
    const withLink = await template(org, { type: "meeting_reminder", notice: "meeting_day", body: "Reminder: {תאריך} at {שעה}. {קישור}", locale: "en" });
    expect(await pick(noLink, "en")).toBe(noLink);
    // queued with the link in the body, the English one with it in the subject only: kept
    const inBody = await template(org, { type: "meeting_reminder", notice: "meeting_hour", subject: "תזכורת", body: "בעוד שעה. {קישור}" });
    await template(org, { type: "meeting_reminder", notice: "meeting_hour", subject: "Soon {קישור}", body: "In an hour.", locale: "en" });
    expect(await pick(inBody, "en")).toBe(inBody);
    // the same field in the same place: taken
    const same = await template(org, { type: "meeting_reminder", notice: "meeting_hour", subject: "Soon", body: "In an hour. {קישור}", locale: "en" });
    expect(await pick(inBody, "en")).toBe(same);
    expect(withLink).toBeDefined();
  });

  it("an inactive queued template is never swapped (today's refusal stays)", async () => {
    const he = await template(org, { type: "meeting_reminder", notice: "meeting_confirm", body: "נקבעה פגישה: {תאריך} {קישור}" });
    const en = await template(org, { type: "meeting_reminder", notice: "meeting_confirm", body: "Meeting set: {תאריך} {קישור}", locale: "en" });
    expect(await pick(he, "en")).toBe(en);
    await asAdmin((q) => q("update public.message_templates set is_active = false where id = $1", [he]));
    expect(await pick(he, "en")).toBe(he);
    // and the helper is stable, for no role
    const vol = await asAdmin(
      async (q) =>
        (await one<{ v: string }>(q, "select provolatile as v from pg_proc where oid = 'app.message_template_for_locale(uuid, public.message_templates, text)'::regprocedure")).v,
    );
    expect(vol).toBe("s");
  });
});

describe("HEB-07: a remake with no kept language follows the document's customer", () => {
  let owner: U;
  let org: string;
  let pipe: { pipelineId: string; stageId: string };

  beforeAll(async () => {
    owner = await createUser("lst-pdf-owner");
    org = await createOrg(owner.id, "עסק הקבצים");
    await asUser(owner.id, (q) =>
      q(
        "insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed') on conflict (organization_id) do update set vat_status = 'licensed'",
        [org],
      ),
    );
    const p = await defaultPipeline(org);
    pipe = { pipelineId: p.pipelineId, stageId: p.stages.find((s) => s.kind === "open")!.id };
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = '{\"orders\": true, \"quotes\": true}'::jsonb where organization_id = $1", [org]));
  });

  const newQuote = (locale: string | null) =>
    asUser(owner.id, async (q) => {
      const contact = (
        await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, preferred_locale) values ($1, 'Dana', $2) returning id", [
          org,
          locale,
        ])
      ).id;
      const deal = (
        await one<{ id: string }>(
          q,
          "insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id, contact_id) values ($1, 'עסקה', $2, $3, $4, $5) returning id",
          [org, pipe.pipelineId, pipe.stageId, owner.id, contact],
        )
      ).id;
      const id = (await one<{ id: string }>(q, "insert into public.quotes (organization_id, title, deal_id) values ($1, 'הצעה', $2) returning id", [org, deal])).id;
      await q("insert into public.quote_lines (organization_id, quote_id, name, quantity, unit_price_agorot) values ($1, $2, 'עבודה', 1, 10000)", [org, id]);
      await q("select public.quote_send($1, $2)", [org, id]);
      return { id, deal, contact };
    });
  const kept = (quoteId: string) =>
    asUser(owner.id, async (q) => (await one<{ l: string | null }>(q, "select public.pdf_kept_locale($1, $2) as l", [org, quoteId])).l);

  type Store = { status: string; path?: string; file_id?: string };
  const sha = (c: string) => c.repeat(64);
  // the staff writer stores the PDF as sent; no header = no agreed language (files.pdf_locale null), as a customer writer
  // whose render disagreed
  const call = (quoteId: string, locale: string | null, path: string | null = null) =>
    asService(async (q) => {
      if (locale !== null) await q("select set_config('request.headers', $1, true)", [JSON.stringify({ "x-crm-pdf-locale": locale })]);
      return (await one<{ r: Store }>(q, "select public.quote_pdf_store($1, $2, $3, 20000, $4, 'quote.pdf', $5) as r", [org, quoteId, owner.id, sha("a"), path])).r;
    });
  const storeFully = async (quoteId: string, locale: string | null) => {
    const first = await call(quoteId, locale);
    expect(first.status).toBe("upload");
    await asAdmin(async (q) => {
      await q("insert into storage.objects (bucket_id, name) values ('record-files', $1) on conflict do nothing", [first.path]);
      await q("update storage.objects set metadata = jsonb_build_object('size', 20000::bigint, 'mimetype', 'application/pdf') where bucket_id = 'record-files' and name = $1", [
        first.path,
      ]);
    });
    const second = await call(quoteId, locale, first.path!);
    expect(second.status).toBe("stored");
    return second.file_id!;
  };

  it("an unknown language (a file made since 021471 with none agreed): the customer's; a file made before stays Hebrew", async () => {
    // no file at all, or nothing to judge: Hebrew, as before
    const nothing = await newQuote("en");
    expect(await kept(nothing.id)).toBe("he");
    // a new file whose writer agreed no language: the customer's (English)
    const unknown = await newQuote("en");
    const file = await storeFully(unknown.id, null);
    expect(await kept(unknown.id)).toBe("en");
    // the same file made before 021471 (rendered in Hebrew then): Hebrew ((690) ב)
    await asAdmin((q) => q("update public.files set created_at = timestamptz '2026-12-01 10:00:00+00' where id = $1", [file]));
    expect(await kept(unknown.id)).toBe("he");
    // a Hebrew customer's unknown file is Hebrew
    const hebrew = await newQuote(null);
    await storeFully(hebrew.id, null);
    expect(await kept(hebrew.id)).toBe("he");
    // a kept language wins over the customer's current one
    const english = await newQuote("en");
    await storeFully(english.id, "he");
    expect(await kept(english.id)).toBe("he");
  });

  it("a member who cannot read the document gets nothing (the wrapper reads it under the caller's RLS first)", async () => {
    const hidden = await newQuote("en");
    await storeFully(hidden.id, null);
    const member = await addMember(org, owner.id, "member", "lst-pdf-member");
    await asAdmin((q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    try {
      const got = await asUser(member.id, async (q) => (await one<{ l: string | null }>(q, "select public.pdf_kept_locale($1, $2) as l", [org, hidden.id])).l);
      expect(got).toBeNull();
      expect(await kept(hidden.id)).toBe("en");
    } finally {
      await asAdmin((q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
    }
  });

  it("an unknown file of a customer gone: the language the link kept", async () => {
    const linked = await newQuote("en");
    await asUser(owner.id, (q) => q("select public.quote_link_create($1, $2)", [org, linked.id]));
    await storeFully(linked.id, null);
    await asAdmin((q) => q("update public.deals set contact_id = null where id = $1", [linked.deal]));
    expect(await kept(linked.id)).toBe("en");
  });
});

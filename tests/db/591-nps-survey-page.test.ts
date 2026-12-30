import { createHash } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asAnon, asService, asUser, closePool, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type R = Record<string, unknown>;

const SITE = "https://mexuzsystem.com";
const IP_A = "a".repeat(64);

/**
 * RET-03 follow-up, owner's answers (923) א, (976) ב, (977) א: a person sends the NPS survey from the contact card as a
 * MARKETING message; the customer answers on a secret-link page with a score 0..10 and an optional comment, kept apart from
 * the score and never audited.
 */
describe("the customer's NPS answer page (RET-03, owner (923) א, (976) ב, (977) א)", () => {
  let owner: U, member: U, viewer: U, outsider: U;
  let org: string, otherOrg: string;
  let n = 0;

  const setFeatures = (o: string, f: Record<string, boolean>) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || $2::jsonb where organization_id = $1", [o, JSON.stringify(f)]));
  const contact = (o: string, u: U, fields: R = {}) =>
    asUser(u.id, async (q) =>
      (
        await q<{ id: string }>(
          "insert into public.contacts (organization_id, first_name, last_name, owner_id, email, phone, preferred_locale) values ($1, 'דנה', $2, $3, $4, $5, $6) returning id",
          [o, `לוי${(n += 1)}`, u.id, fields.email ?? null, fields.phone ?? null, fields.locale ?? null],
        )
      ).rows[0].id,
    );
  const grant = (o: string, c: string, channel = "email") =>
    asAdmin((q) => q("insert into public.consents (organization_id, contact_id, channel, state, source) values ($1, $2, $3, 'granted', 'form')", [o, c, channel]));
  const send = (u: U, o: string, c: string, channel: string | null = null) =>
    asUser(u.id, async (q) => (await q<{ r: R }>("select public.nps_survey_send($1, $2, $3) as r", [o, c, channel])).rows[0].r);
  const requestOf = (c: string) =>
    asAdmin(async (q) => (await q<R>("select * from app.nps_requests where contact_id = $1 order by created_at desc limit 1", [c])).rows[0]);
  const compose = async (job: string) => {
    const lease = await asAdmin(async (q) =>
      (
        await q<{ lease_id: string }>(
          `with l as (select gen_random_uuid() as id)
           update app.jobs j set status = 'running', lease_id = l.id, send_checked_lease = l.id, usage_counted = true, attempts = 1,
                                 locked_until = now() + interval '5 minutes', composed_lease = null
             from l where j.id = $1 returning j.lease_id`,
          [job],
        )
      ).rows[0].lease_id,
    );
    return asService(async (q) => (await q<{ r: R }>("select public.email_job_compose($1, $2, $3) as r", [job, lease, SITE])).rows[0].r);
  };
  const tokenOf = (text: string) => {
    const m = /\/f\/nps\/([0-9a-f]{64})/.exec(text);
    expect(m, text).not.toBeNull();
    return (m as RegExpExecArray)[1];
  };
  const page = (token: string, ip: string | null = IP_A) => asService(async (q) => (await q<{ r: R }>("select public.nps_public($1, $2) as r", [token, ip])).rows[0].r);
  const submit = (token: string, score: number | null, comment: string | null = null, ip: string | null = IP_A) =>
    asService(async (q) => (await q<{ r: R }>("select public.nps_public_submit($1, $2, $3, $4) as r", [token, ip, score, comment])).rows[0].r);
  /** A contact with a granted email, a survey sent and composed: its token and request. */
  const surveyed = async (fields: R = {}) => {
    const c = await contact(org, owner, { email: `nps${n + 1}@example.test`, ...fields });
    await grant(org, c);
    const sent = await send(owner, org, c);
    expect(sent).toMatchObject({ ok: true, channel: "email" });
    const req = await requestOf(c);
    const answer = await compose(req.job_id as string);
    return { contact: c, request: req, answer, token: tokenOf(String(answer.text)) };
  };

  beforeAll(async () => {
    owner = await createUser("nps-owner");
    org = await createOrg(owner.id, "מספרת הדר");
    member = await addMember(org, owner.id, "member", "nps-member");
    viewer = await addMember(org, owner.id, "viewer", "nps-viewer");
    outsider = await createUser("nps-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    await asAdmin(async (q) => {
      await q("update public.organizations set timezone = 'UTC', phone = '03-5550000' where id = $1", [org]);
      await q(
        "insert into public.org_document_settings (organization_id, phone, address_line, city) values ($1, '03-5550000', 'הרצל 1', 'תל אביב') on conflict (organization_id) do update set phone = excluded.phone, address_line = excluded.address_line, city = excluded.city",
        [org],
      );
      await q("insert into public.org_message_settings (organization_id, window_from, window_until, skip_rest_days) values ($1, '00:00', '23:59', false) on conflict (organization_id) do update set window_from = '00:00', window_until = '23:59', skip_rest_days = false", [org]);
      // a worker asked for email and SMS lately (else the send answers `unavailable`)
      await q("update app.message_channels_asked set last_asked_at = now() where channel in ('email', 'sms')");
    });
  });

  it("needs the plan key; then refuses without an address or a marketing grant", async () => {
    const c = await contact(org, owner, { email: "first@example.test" });
    // owner (967) ב puts nps_surveys in basic and up: turn it off to see the refusal
    await setFeatures(org, { nps_surveys: false });
    expect(await send(owner, org, c)).toEqual({ ok: false, reason: "feature_off" });
    await setFeatures(org, { nps_surveys: true });
    await setFeatures(otherOrg, { nps_surveys: true });
    // marketing (owner (977) א): no recorded grant = nothing queued
    expect(await send(owner, org, c)).toEqual({ ok: false, reason: "no_consent" });
    const noAddress = await contact(org, owner);
    expect(await send(owner, org, noAddress)).toEqual({ ok: false, reason: "no_address" });
    expect(await send(owner, org, noAddress, "sms")).toEqual({ ok: false, reason: "no_address" });
    // an opt-out after the grant wins
    await grant(org, c);
    await asAdmin((q) => q("insert into public.consents (organization_id, contact_id, channel, state, source) values ($1, $2, 'email', 'withdrawn', 'form')", [org, c]));
    expect(await send(owner, org, c)).toEqual({ ok: false, reason: "no_consent" });
    expect((await pgError(send(owner, org, c, "whatsapp"))).hint).toBe("nps_survey:channel");
  });

  it("queues one marketing message with ids only, seeds the system's DRAFT templates, and allows one open survey a contact", async () => {
    const c = await contact(org, member, { email: "second@example.test" });
    await grant(org, c);
    const sent = await send(member, org, c);
    expect(sent).toMatchObject({ ok: true, channel: "email" });
    const req = await requestOf(c);
    expect(req).toMatchObject({ contact_id: c, channel: "email", created_by: member.id, answered_at: null, token_hash: null });
    const job = await asAdmin(async (q) => (await q<{ payload: R; status: string }>("select payload, status from app.jobs where id = $1", [req.job_id])).rows[0]);
    expect(Object.keys(job.payload).sort()).toEqual(["channel", "contact_id", "event_at", "message_type", "nps_request_id", "template_id"]);
    expect(job.payload).toMatchObject({ channel: "email", message_type: "nps_survey", contact_id: c, nps_request_id: req.id });
    const templates = await asAdmin(async (q) =>
      (await q<{ name: string; channel: string; wording_version: string; locale: string }>("select name, channel, wording_version, locale from public.message_templates where organization_id = $1 and notice_kind = 'nps_survey' order by channel", [org])).rows,
    );
    expect(templates).toEqual([
      { name: "סקר המלצה (אימייל)", channel: "email", wording_version: "nps-draft-1", locale: "he" },
      { name: "סקר המלצה (SMS)", channel: "sms", wording_version: "nps-draft-1", locale: "he" },
    ]);
    // seeded as the server: no person named in the audit entries
    expect(await asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int n from public.audit_log where organization_id = $1 and entity_type = 'message_templates' and actor_id is not null and entity_id in (select id from public.message_templates where notice_kind = 'nps_survey')", [org])).rows[0].n)).toBe(0);
    // one open survey per contact
    expect(await send(owner, org, c)).toEqual({ ok: false, reason: "open" });
    // a refused job frees it
    await asAdmin((q) => q("update app.jobs set status = 'refused', finished_at = now() where id = $1", [req.job_id]));
    expect(await send(owner, org, c)).toMatchObject({ ok: true });
  });

  it("who may send: a writer who reads the contact; never a viewer, an outsider, or past 30 an hour", async () => {
    const c = await contact(org, owner, { email: "rights@example.test" });
    await grant(org, c);
    expect(await send(viewer, org, c)).toEqual({ ok: false, reason: "not_permitted" });
    // an outsider reads nothing (RLS), and the definer refuses them too
    expect(await send(outsider, org, c)).toEqual({ ok: false, reason: "not_found" });
    const direct = await asUser(outsider.id, async (q) => (await q<{ r: R }>("select app.nps_survey_enqueue($1, $2, null) as r", [org, c])).rows[0].r);
    expect(direct).toEqual({ ok: false, reason: "not_permitted" });
    // another business's contact id from one's own business: not found
    expect(await send(outsider, otherOrg, c)).toEqual({ ok: false, reason: "not_found" });
    // 30 a person an hour
    await asAdmin((q) =>
      q(
        "insert into app.nps_requests (organization_id, contact_id, channel, created_by, answered_at) select $1, $2, 'email', $3, now() from generate_series(1, 30)",
        [org, c, owner.id],
      ),
    );
    expect(await send(owner, org, c)).toEqual({ ok: false, reason: "rate" });
    await asAdmin((q) => q("update app.nps_requests set created_at = now() - interval '2 hours' where created_by = $1", [owner.id]));
    expect(await send(owner, org, c)).toMatchObject({ ok: true });
  });

  it("the composer: the marketing envelope, the unsubscribe link and the survey link minted last (only its hash kept)", async () => {
    const s = await surveyed();
    expect(s.answer.refused).toBeUndefined();
    expect(String(s.answer.subject)).toMatch(/^פרסומת/);
    expect(String(s.answer.text)).toContain(`${SITE}/f/nps/${s.token}`);
    expect(String(s.answer.text)).toContain("/f/unsub/");
    expect(s.answer.links).toContain(`${SITE}/f/nps/${s.token}`);
    const req = await requestOf(s.contact);
    expect(req.token_hash).toBe(createHash("sha256").update(s.token).digest("hex"));
    expect(req.link_issued_at).not.toBeNull();
  });

  it("the page: display fields only, one not-found rule, service_role only", async () => {
    const s = await surveyed();
    const open = await page(s.token);
    expect(Object.keys(open).sort()).toEqual(["brand", "built_with", "business", "locale", "notice", "status"]);
    expect(open).toMatchObject({ status: "open", business: "מספרת הדר", locale: "he" });
    expect(JSON.stringify(open)).not.toContain(s.contact);
    expect(JSON.stringify(open)).not.toContain(org);
    expect(JSON.stringify(open)).not.toContain("דנה");
    expect((await pgError(page("0".repeat(64)))).code).toBe("P0002");
    expect((await pgError(page("not-a-token"))).code).toBe("P0002");
    expect((await pgError(asUser(owner.id, (q) => q("select public.nps_public($1, null)", [s.token])))).code).toBe("42501");
    expect((await pgError(asAnon((q) => q("select public.nps_public_submit($1, null, 9, null)", [s.token])))).code).toBe("42501");
    // past its end, the business's pages closed, the key gone or the contact in the bin = not found
    await asAdmin((q) => q("update app.nps_requests set expires_at = now() - interval '1 second' where id = $1", [s.request.id]));
    expect((await pgError(page(s.token))).code).toBe("P0002");
    await asAdmin((q) => q("update app.nps_requests set expires_at = now() + interval '30 days' where id = $1", [s.request.id]));
    await asAdmin((q) => q("update public.contacts set deleted_at = now() where id = $1", [s.contact]));
    expect((await pgError(page(s.token))).code).toBe("P0002");
    await asAdmin((q) => q("update public.contacts set deleted_at = null where id = $1", [s.contact]));
    await setFeatures(org, { nps_surveys: false });
    expect((await pgError(page(s.token))).code).toBe("P0002");
    await setFeatures(org, { nps_surveys: true });
    expect((await page(s.token)).status).toBe("open");
  });

  it("one answer per link: the score with source survey, the comment apart and never audited", async () => {
    const s = await surveyed();
    expect(await submit(s.token, 11)).toEqual({ status: "invalid", field: "score" });
    expect(await submit(s.token, null)).toEqual({ status: "invalid", field: "score" });
    expect(await submit(s.token, 3, "x".repeat(501))).toEqual({ status: "invalid", field: "comment" });
    const secret = "התור התעכב שעה" + String.fromCharCode(8207);
    expect(await submit(s.token, 3, `  ${secret}  `)).toEqual({ status: "saved" });
    expect(await submit(s.token, 10, "שוב")).toEqual({ status: "answered" });
    const rows = await asAdmin(async (q) =>
      (await q<{ id: string; score: number; source: string; recorded_by: string | null; comment: string | null }>(
        "select r.id, r.score, r.source, r.recorded_by, c.comment from public.nps_responses r left join public.nps_response_comments c on c.response_id = r.id where r.contact_id = $1",
        [s.contact],
      )).rows,
    );
    expect(rows).toEqual([{ id: rows[0].id, score: 3, source: "survey", recorded_by: null, comment: "התור התעכב שעה" }]);
    const req = await requestOf(s.contact);
    expect(req.response_id).toBe(rows[0].id);
    expect(req.answered_at).not.toBeNull();
    // never in the audit log (owner (976) ב)
    expect(await asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int n from public.audit_log where organization_id = $1 and changes::text like '%התור התעכב%'", [org])).rows[0].n)).toBe(0);
    expect(await asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int n from pg_trigger where tgrelid = 'public.nps_response_comments'::regclass and not tgisinternal")).rows[0].n)).toBe(0);
    // the page now says answered (no form, no notice)
    expect(await page(s.token)).toMatchObject({ status: "answered" });
    expect((await page(s.token)).notice).toBeUndefined();
    // the card shows the comment to whoever reads the contact; another business sees nothing
    const summary = await asUser(member.id, async (q) => (await q<{ r: R }>("select public.nps_contact_summary($1, $2) as r", [org, s.contact])).rows[0].r);
    expect(summary).toMatchObject({ score: 3, source: "survey", comment: "התור התעכב שעה" });
    expect(await asUser(outsider.id, async (q) => (await q<{ n: number }>("select count(*)::int n from public.nps_response_comments where organization_id = $1", [org])).rows[0].n)).toBe(0);
    // no client writes the comments
    expect((await pgError(asUser(owner.id, (q) => q("update public.nps_response_comments set comment = 'x' where response_id = $1", [rows[0].id])))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("delete from public.nps_response_comments where response_id = $1", [rows[0].id])))).code).toBe("42501");
    // a job of an answered survey is refused by the composer
    expect((await compose(s.request.job_id as string)).refused).toBe("survey_answered");
  });

  it("limits after the lookup: 60 per sender and 120 per link in 10 minutes, page and submit together", async () => {
    const s = await surveyed();
    for (let i = 0; i < 59; i += 1) await page(s.token);
    // the 60th call of this sender (a submit) still counts
    await submit(s.token, 11);
    expect(await page(s.token)).toEqual({ rate_limited: true });
    expect(await submit(s.token, 5)).toEqual({ rate_limited: true });
    // another sender still reads it, until the link's own 120; it must not share IP_A's (full) bucket of this request
    // (1,024 buckets keyed by the random request id, so a fixed second hash would collide about once in 1,024 runs)
    const bucketOf = (h: string) =>
      asAdmin(async (q) =>
        (await q<{ b: number }>("select (((hashtextextended(app.nps_link_sender($1, $2), 0) % 1024) + 1024) % 1024)::int as b", [s.request.id, h])).rows[0].b,
      );
    const fullBucket = await bucketOf(IP_A);
    let other = "b".repeat(64);
    for (let i = 0; (await bucketOf(other)) === fullBucket; i++) other = createHash("sha256").update(`nps-other-${i}`).digest("hex");
    expect((await page(s.token, other)).status).toBeDefined();
    await asAdmin((q) => q("update app.nps_requests set window_count = 120 where id = $1", [s.request.id]));
    expect(await page(s.token, "c".repeat(64))).toEqual({ rate_limited: true });
    // no hash kept: only bucket numbers
    const kept = await asAdmin(async (q) => (await q<{ cols: string[] }>("select array_agg(column_name::text order by column_name) cols from information_schema.columns where table_schema = 'app' and table_name = 'nps_link_view_counts'")).rows[0].cols);
    expect(kept).toEqual(["bucket", "request_id", "views", "window_start"]);
  });

  it("an English customer gets only the English template (HEB-07); a merge moves requests and scores; a purge takes the comment", async () => {
    const en = await contact(org, owner, { email: "english@example.test", locale: "en" });
    await grant(org, en);
    expect(await send(owner, org, en)).toMatchObject({ ok: true });
    const req = await requestOf(en);
    const tpl = await asAdmin(async (q) => (await q<{ locale: string }>("select locale from public.message_templates where id = $1", [req.template_id])).rows[0]);
    expect(tpl.locale).toBe("en");
    const answer = await compose(req.job_id as string);
    expect(String(answer.text)).toContain("how likely are you to recommend");
    expect((await page(tokenOf(String(answer.text)))).locale).toBe("en");

    const s = await surveyed();
    expect(await submit(s.token, 8, "מעולה")).toEqual({ status: "saved" });
    const keep = await contact(org, owner, { email: "keep@example.test" });
    await asUser(owner.id, (q) => q("select public.merge_records($1, 'contact', $2, $3, '{}'::jsonb)", [org, keep, s.contact]));
    expect(await asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int n from app.nps_requests where contact_id = $1", [keep])).rows[0].n)).toBe(1);
    expect(await asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int n from public.nps_responses where contact_id = $1", [keep])).rows[0].n)).toBe(1);
    // a purge (the first step of every privacy erasure) takes the score, its comment and the request
    await asAdmin(async (q) => {
      await q("update public.contacts set deleted_at = now() where id = $1", [keep]);
      await q("delete from public.contacts where id = $1", [keep]);
    });
    expect(await asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int n from public.nps_response_comments where comment = 'מעולה'")).rows[0].n)).toBe(0);
    expect(await asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int n from app.nps_requests where contact_id = $1", [keep])).rows[0].n)).toBe(0);
  });

  it("owner (984) ג: a score of 0..6 tells the contact's owner (else the owners and admins), name and score only; nothing for 7..10", async () => {
    const notices = (u: U) =>
      asAdmin(async (q) => (await q<{ title: string; body: string; entity_type: string; entity_id: string }>(
        "select title, body, entity_type, entity_id from public.notifications where organization_id = $1 and user_id = $2 and title like 'סקר המלצה: התקבל%' order by created_at", [org, u.id])).rows);
    const before = (await notices(owner)).length;
    const high = await surveyed();
    expect(await submit(high.token, 7, "סוד גבוה")).toEqual({ status: "saved" });
    expect((await notices(owner)).length).toBe(before);
    // the contact's owner (the owner here) gets it, with the name and the score only
    const low = await surveyed();
    expect(await submit(low.token, 4, "תגובה פרטית")).toEqual({ status: "saved" });
    const got = (await notices(owner)).slice(before);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ entity_type: "contact", entity_id: low.contact });
    expect(got[0].body).toContain("ציון 4 מתוך 10");
    expect(JSON.stringify(got)).not.toContain("תגובה פרטית");
    // an owner who left (or is a viewer) = the active owners and admins
    const lost = await surveyed();
    await asAdmin((q) => q("update public.contacts set owner_id = $2 where id = $1", [lost.contact, viewer.id]));
    const ownerBefore = (await notices(owner)).length;
    expect(await submit(lost.token, 0)).toEqual({ status: "saved" });
    expect((await notices(viewer)).length).toBe(0);
    expect((await notices(owner)).length).toBe(ownerBefore + 1);
    expect((await notices(member)).length).toBe(0);
  });

  it("review of 27 December 2026: the definer judges the caller's read rule itself; no envelope details or no worker = refused", async () => {
    const c = await contact(org, owner, { email: "review@example.test" });
    await grant(org, c);
    // a member who does not read the owner's contact under `own` visibility, calling the definer directly: not found
    await asAdmin((q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    try {
      const direct = await asUser(member.id, async (q) => (await q<{ r: R }>("select app.nps_survey_enqueue($1, $2, null) as r", [org, c])).rows[0].r);
      expect(direct).toEqual({ ok: false, reason: "not_found" });
    } finally {
      await asAdmin((q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
    }
    // the marketing envelope needs the business's address
    await asAdmin((q) => q("update public.org_document_settings set address_line = null, city = null where organization_id = $1", [org]));
    try {
      expect(await send(owner, org, c)).toEqual({ ok: false, reason: "business_details" });
    } finally {
      await asAdmin((q) => q("update public.org_document_settings set address_line = 'הרצל 1', city = 'תל אביב' where organization_id = $1", [org]));
    }
    // no worker asked for email in the last day: nothing queued
    await asAdmin((q) => q("update app.message_channels_asked set last_asked_at = now() - interval '2 days' where channel = 'email'"));
    try {
      expect(await send(owner, org, c)).toEqual({ ok: false, reason: "unavailable" });
      expect(await asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int n from app.nps_requests where contact_id = $1", [c])).rows[0].n)).toBe(0);
    } finally {
      await asAdmin((q) => q("update app.message_channels_asked set last_asked_at = now() where channel = 'email'"));
    }
    expect(await send(owner, org, c)).toMatchObject({ ok: true });
  });

  it("the comment drops every invisible character of the project's class but keeps its line breaks", async () => {
    const s = await surveyed();
    const dirty = "א" + String.fromCodePoint(0x61c, 0xad, 0x180e, 0x200b, 0x2066, 0xfe0f, 0xe0041) + "ב\r\nשורה שנייה\t.";
    expect(await submit(s.token, 9, dirty)).toEqual({ status: "saved" });
    const stored = await asAdmin(async (q) =>
      (await q<{ comment: string }>("select c.comment from public.nps_response_comments c join app.nps_requests r on r.response_id = c.response_id where r.id = $1", [s.request.id])).rows[0].comment);
    expect(stored).toBe("אב\nשורה שנייה.");
  });

  it("(984) ג: an owner whose custom role hides the contact is passed over; owners and admins are told instead", async () => {
    await setFeatures(org, { nps_surveys: true, custom_roles: true });
    const role = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>(
        "insert into public.custom_roles (organization_id, name, base_role, scopes, denied) values ($1, 'בלי אנשי קשר', 'member', $2, '{}') returning id",
        [org, JSON.stringify({ contact: { view: "none" } })],
      )).rows[0].id);
    const low = await surveyed();
    await asAdmin((q) => q("update public.contacts set owner_id = $2 where id = $1", [low.contact, member.id]));
    await asUser(owner.id, (q) => q("select public.set_member_custom_role($1, $2, $3)", [org, member.id, role]));
    const count = (u: U) =>
      asAdmin(async (q) => (await q<{ n: number }>("select count(*)::int n from public.notifications where organization_id = $1 and user_id = $2 and entity_id = $3 and title like 'סקר המלצה: התקבל%'", [org, u.id, low.contact])).rows[0].n);
    try {
      expect(await submit(low.token, 2)).toEqual({ status: "saved" });
      expect(await count(member)).toBe(0);
      expect(await count(owner)).toBe(1);
    } finally {
      await asUser(owner.id, (q) => q("select public.set_member_custom_role($1, $2, null)", [org, member.id]));
    }
  });

  it("the comment: a lone carriage return is a line break; spaces and line breaks around it go; only those = no comment", async () => {
    const a = await surveyed();
    expect(await submit(a.token, 9, " \n\r\n  ראשונה\rשנייה \r\n\n ")).toEqual({ status: "saved" });
    const b = await surveyed();
    expect(await submit(b.token, 9, "  \r\n\r \n ")).toEqual({ status: "saved" });
    const comment = (req: string) =>
      asAdmin(async (q) => (await q<{ comment: string }>("select c.comment from public.nps_response_comments c join app.nps_requests r on r.response_id = c.response_id where r.id = $1", [req])).rows[0]?.comment ?? null);
    expect(await comment(a.request.id as string)).toBe("ראשונה\nשנייה");
    expect(await comment(b.request.id as string)).toBeNull();
  });
});

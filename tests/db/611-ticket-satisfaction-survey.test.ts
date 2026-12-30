import { createHash } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asAnon, asService, asUser, closePool, count, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type R = Record<string, unknown>;

const SITE = "https://mexuzsystem.com";
const IP_A = "a".repeat(64);

/**
 * TKT-05 (owner's answer (1031) א, migration ticket_satisfaction_survey): when a ticket closes, once per ticket, a SERVICE
 * message (no envelope, no unsubscribe link, no offer, no outside link) on the channel the customer used carries a link to a
 * secret-link page (hard rule 5's pattern) where the customer gives a score 1..5 and an optional comment, kept apart from the
 * score, never audited, emptied by a privacy erasure. A business switch, off by default; the tickets key.
 */
describe("the ticket satisfaction survey (TKT-05, owner (1031) א)", () => {
  let owner: U, member: U, viewer: U, outsider: U;
  let org: string, otherOrg: string;
  let n = 0;

  const setFeatures = (o: string, f: Record<string, boolean>) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || $2::jsonb where organization_id = $1", [o, JSON.stringify(f)]));
  const contact = (fields: R = {}) =>
    asUser(owner.id, async (q) =>
      (
        await q<{ id: string }>(
          "insert into public.contacts (organization_id, first_name, last_name, owner_id, email, phone, preferred_locale) values ($1, 'דנה', $2, $3, $4, $5, $6) returning id",
          [org, `כהן${(n += 1)}`, owner.id, fields.email ?? null, fields.phone ?? null, fields.locale ?? null],
        )
      ).rows[0].id,
    );
  const ticket = (c: string | null, channel = "email") =>
    asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.tickets (organization_id, subject, contact_id, channel) values ($1, 'המדפסת', $2, $3) returning id", [org, c, channel])).rows[0].id,
    );
  const close = (t: string, u: U = owner) => asUser(u.id, (q) => q("update public.tickets set status = 'closed' where id = $1", [t]));
  const requestOf = (t: string) => asAdmin(async (q) => (await q<R>("select * from app.ticket_survey_requests where ticket_id = $1", [t])).rows[0]);
  const status = (u: U, t: string) => asUser(u.id, async (q) => (await q<{ r: R }>("select public.ticket_survey_status($1, $2) as r", [org, t])).rows[0].r);
  const setSwitch = (u: U, on: boolean) => asUser(u.id, async (q) => (await q<{ r: R }>("select public.ticket_survey_set($1, $2) as r", [org, on])).rows[0].r);
  const compose = async (job: string, kind: "email" | "sms" = "email") => {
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
    return asService(async (q) => (await q<{ r: R }>(`select public.${kind}_job_compose($1, $2, $3) as r`, [job, lease, SITE])).rows[0].r);
  };
  const tokenOf = (text: string) => {
    const m = /\/f\/csat\/([0-9a-f]{64})/.exec(text);
    expect(m, text).not.toBeNull();
    return (m as RegExpExecArray)[1];
  };
  const page = (token: string, ip: string | null = IP_A) =>
    asService(async (q) => (await q<{ r: R }>("select public.ticket_survey_public($1, $2) as r", [token, ip])).rows[0].r);
  const submit = (token: string, score: number | null, comment: string | null = null, ip: string | null = IP_A) =>
    asService(async (q) => (await q<{ r: R }>("select public.ticket_survey_public_submit($1, $2, $3, $4) as r", [token, ip, score, comment])).rows[0].r);
  /** A contact with an email, a ticket closed and its survey composed: its token, request and answer. */
  const surveyed = async (fields: R = {}) => {
    const c = await contact({ email: `csat${n + 1}@example.test`, ...fields });
    const t = await ticket(c);
    await close(t);
    const req = await requestOf(t);
    expect(req).toMatchObject({ outcome: "queued", channel: "email", contact_id: c });
    const answer = await compose(req.job_id as string);
    expect(answer.refused, JSON.stringify(answer)).toBeUndefined();
    return { contact: c, ticket: t, request: req, answer, token: tokenOf(String(answer.text)) };
  };

  beforeAll(async () => {
    owner = await createUser("csat-owner");
    org = await createOrg(owner.id, "מעבדת הדר");
    member = await addMember(org, owner.id, "member", "csat-member");
    viewer = await addMember(org, owner.id, "viewer", "csat-viewer");
    outsider = await createUser("csat-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    await setFeatures(org, { tickets: true });
    await asAdmin(async (q) => {
      await q("update public.organizations set timezone = 'UTC', phone = '03-5550000' where id = $1", [org]);
      await q("insert into public.org_message_settings (organization_id, window_from, window_until, skip_rest_days) values ($1, '00:00', '23:59', false) on conflict (organization_id) do update set window_from = '00:00', window_until = '23:59', skip_rest_days = false", [org]);
      await q("update app.message_channels_asked set last_asked_at = now() where channel in ('email', 'sms')");
    });
  });

  it("the switch: off by default, owners and admins only, the key to switch on; nothing is sent while off", async () => {
    expect(await asUser(member.id, async (q) => (await q<{ r: R }>("select public.ticket_survey_settings($1) as r", [org])).rows[0].r)).toEqual({ in_plan: true, enabled: false });
    const c = await contact({ email: "off@example.test" });
    const t = await ticket(c);
    await close(t);
    expect(await requestOf(t)).toBeUndefined();
    expect((await pgError(setSwitch(member, true))).code).toBe("42501");
    expect((await pgError(setSwitch(outsider, true))).code).toBe("42501");
    expect((await pgError(asUser(outsider.id, (q) => q("select public.ticket_survey_settings($1)", [org])))).code).toBe("42501");
    await setFeatures(org, { tickets: false });
    expect((await pgError(setSwitch(owner, true))).hint).toBe("feature:tickets");
    await setFeatures(org, { tickets: true });
    expect(await setSwitch(owner, true)).toEqual({ in_plan: true, enabled: true });
    expect(await asAdmin((q) => count(q, "select 1 from public.audit_log where organization_id = $1 and action = 'ticket_survey'", [org]))).toBe(1);
    // no client reads the app tables
    expect((await pgError(asUser(owner.id, (q) => q("select * from app.ticket_survey_requests")))).code).toBe("42501");
  });

  it("at the close: one service message with ids only, the system's DRAFT templates seeded; never twice for a ticket", async () => {
    const c = await contact({ email: "first@example.test" });
    const t = await ticket(c);
    await close(t);
    const req = await requestOf(t);
    expect(req).toMatchObject({ outcome: "queued", channel: "email", contact_id: c, lead_id: null, token_hash: null });
    const job = await asAdmin(async (q) => (await q<{ payload: R }>("select payload from app.jobs where id = $1", [req.job_id])).rows[0]);
    expect(Object.keys(job.payload).sort()).toEqual(["channel", "contact_id", "event_at", "message_type", "template_id", "ticket_survey_request_id"]);
    expect(job.payload).toMatchObject({ message_type: "ticket_survey", ticket_survey_request_id: req.id });
    const templates = await asAdmin(async (q) =>
      (await q<{ name: string; channel: string; wording_version: string; message_type: string }>("select name, channel, wording_version, message_type from public.message_templates where organization_id = $1 and notice_kind = 'ticket_survey' order by channel", [org])).rows,
    );
    expect(templates).toEqual([
      { name: "סקר שביעות רצון מפנייה (אימייל)", channel: "email", wording_version: "csat-draft-1", message_type: "ticket_survey" },
      { name: "סקר שביעות רצון מפנייה (SMS)", channel: "sms", wording_version: "csat-draft-1", message_type: "ticket_survey" },
    ]);
    // reopened and closed again: no second survey
    await asUser(owner.id, (q) => q("update public.tickets set status = 'open' where id = $1", [t]));
    await close(t);
    expect(await asAdmin((q) => count(q, "select 1 from app.ticket_survey_requests where ticket_id = $1", [t]))).toBe(1);
    // the composer refuses while it is open again
    await asUser(owner.id, (q) => q("update public.tickets set status = 'open' where id = $1", [t]));
    expect((await compose(req.job_id as string)).refused).toBe("ticket_reopened");
    // the ticket's page tells staff what happened; an outsider gets nothing
    expect(await status(owner, t)).toMatchObject({ state: "queued", channel: "email" });
    expect(await status(outsider, t)).toBeNull();
    // RVW-261: the door itself answers nothing to a member who does not read the ticket (a direct call, past the wrapper)
    const door = (u: U) => asUser(u.id, async (q) => (await q<{ r: R | null }>("select app.ticket_survey_status_of($1, $2) as r", [org, t])).rows[0].r);
    expect(await door(member)).toMatchObject({ state: "queued" });
    await asAdmin((q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    expect(await door(member)).toBeNull();
    expect(await door(owner)).toMatchObject({ state: "queued" });
    await asAdmin((q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
    // a person never makes a template of the type
    expect((await pgError(asUser(owner.id, (q) => q("insert into public.message_templates (organization_id, name, channel, message_type, body) values ($1, 'x', 'sms', 'ticket_survey', 'שלום {קישור לסקר}')", [org])))).code).toBe("23514");
  });

  it("skipped, with its reason: a channel the survey does not use, no address, a blocked address, a company alone", async () => {
    const inPerson = await ticket(await contact({ email: "inperson@example.test" }), "in_person");
    await close(inPerson);
    expect(await requestOf(inPerson)).toMatchObject({ outcome: "skipped", skip_reason: "channel" });
    const wa = await ticket(await contact({ email: "wa@example.test" }), "whatsapp");
    await close(wa);
    expect(await requestOf(wa)).toMatchObject({ outcome: "skipped", skip_reason: "channel" });
    const bare = await ticket(await contact({}));
    await close(bare);
    expect(await requestOf(bare)).toMatchObject({ outcome: "skipped", skip_reason: "no_address" });
    expect(await status(owner, bare)).toMatchObject({ state: "skipped", reason: "no_address" });
    const nobody = await ticket(null);
    await close(nobody);
    expect(await requestOf(nobody)).toMatchObject({ outcome: "skipped", skip_reason: "no_customer" });
    // a service message: a withdrawn marketing consent does not stop it, a blocklist entry does
    const optedOut = await contact({ email: "optout@example.test" });
    await asAdmin((q) => q("insert into public.consents (organization_id, contact_id, channel, state, source) values ($1, $2, 'email', 'withdrawn', 'form')", [org, optedOut]));
    const t1 = await ticket(optedOut);
    await close(t1);
    expect(await requestOf(t1)).toMatchObject({ outcome: "queued" });
    await asUser(owner.id, (q) => q("select public.consent_blocklist_add($1, 'all', $2, 'complaint')", [org, ["blocked@example.test"]]));
    const t2 = await ticket(await contact({ email: "blocked@example.test" }));
    await close(t2);
    expect(await requestOf(t2)).toMatchObject({ outcome: "skipped", skip_reason: "blocked" });
  });

  it("the composer: no marketing envelope, no unsubscribe link; the survey link minted last (only its hash kept)", async () => {
    const s = await surveyed();
    expect(String(s.answer.subject)).not.toMatch(/פרסומת/);
    expect(String(s.answer.text)).not.toContain("/f/unsub/");
    expect(s.answer.list_unsubscribe ?? null).toBeNull();
    expect(String(s.answer.text)).toContain(`${SITE}/f/csat/${s.token}`);
    const req = await requestOf(s.ticket);
    expect(req.token_hash).toBe(createHash("sha256").update(s.token).digest("hex"));
    // the SMS composer too, for a ticket that came by phone
    const c = await contact({ phone: "0501234567" });
    await asAdmin((q) => q("update app.sms_balances set balance = 100 where organization_id = $1", [org]).catch(() => undefined));
    const t = await ticket(c, "phone");
    await close(t);
    const sms = await requestOf(t);
    if (sms.outcome === "queued") {
      const answer = await compose(sms.job_id as string, "sms");
      if (!answer.refused) {
        expect(String(answer.text)).toContain("/f/csat/");
        expect(String(answer.text)).not.toContain("/f/unsub/");
      }
    } else {
      // no loaded SMS balance in the test business: the survey says why
      expect(sms.skip_reason).toBe("no_address");
    }
  });

  it("the template: an offer or an outside link in the business's edit is refused when sending (the service rule)", async () => {
    const tpl = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.message_templates where organization_id = $1 and notice_kind = 'ticket_survey' and channel = 'email'", [org])).rows[0].id);
    const problem = (body: string) =>
      asAdmin(async (q) => {
        await q("begin");
        await q("update public.message_templates set body = $2 where id = $1", [tpl, body]);
        const r = (await q<{ p: string | null }>("select app.message_template_sendable($1, $2) as p", [org, tpl])).rows[0].p;
        await q("rollback");
        return r;
      });
    expect(await problem("שלום {שם פרטי}, קבלו 20% הנחה: {קישור לסקר}")).toBe("offer");
    expect(await problem("שלום {שם פרטי}, בקרו ב-https://example.com {קישור לסקר}")).toBe("external_link");
    expect(await problem("שלום {שם פרטי}, {קישור לסקר}")).toBeNull();
  });

  it("the page: display fields only, one not-found rule, service_role only", async () => {
    const s = await surveyed();
    const open = await page(s.token);
    expect(Object.keys(open).sort()).toEqual(["brand", "built_with", "business", "locale", "notice", "status"]);
    expect(open).toMatchObject({ status: "open", business: "מעבדת הדר", locale: "he" });
    for (const secret of [s.contact, s.ticket, org, "דנה", "המדפסת"]) expect(JSON.stringify(open)).not.toContain(secret);
    expect((await pgError(page("0".repeat(64)))).code).toBe("P0002");
    expect((await pgError(page("not-a-token"))).code).toBe("P0002");
    expect((await pgError(asUser(owner.id, (q) => q("select public.ticket_survey_public($1, null)", [s.token])))).code).toBe("42501");
    expect((await pgError(asAnon((q) => q("select public.ticket_survey_public_submit($1, null, 5, null)", [s.token])))).code).toBe("42501");
    await asAdmin((q) => q("update app.ticket_survey_requests set expires_at = now() - interval '1 second' where id = $1", [s.request.id]));
    expect((await pgError(page(s.token))).code).toBe("P0002");
    await asAdmin((q) => q("update app.ticket_survey_requests set expires_at = now() + interval '14 days' where id = $1", [s.request.id]));
    await asAdmin((q) => q("update public.tickets set deleted_at = now() where id = $1", [s.ticket]));
    expect((await pgError(page(s.token))).code).toBe("P0002");
    await asAdmin((q) => q("update public.tickets set deleted_at = null where id = $1", [s.ticket]));
    await setFeatures(org, { tickets: false });
    expect((await pgError(page(s.token))).code).toBe("P0002");
    await setFeatures(org, { tickets: true });
    expect((await page(s.token)).status).toBe("open");
    // review (LOW): a ticket opened again answers not found (page and submit) until it is resolved or closed again
    await asUser(owner.id, (q) => q("update public.tickets set status = 'open' where id = $1", [s.ticket]));
    expect((await pgError(page(s.token))).code).toBe("P0002");
    expect((await pgError(submit(s.token, 4))).code).toBe("P0002");
    await asUser(owner.id, (q) => q("update public.tickets set status = 'resolved' where id = $1", [s.ticket]));
    expect((await page(s.token)).status).toBe("open");
  });

  it("one answer per link: the score, the comment apart and never audited; shown to whoever reads the ticket", async () => {
    const s = await surveyed();
    expect(await submit(s.token, 0)).toEqual({ status: "invalid", field: "score" });
    expect(await submit(s.token, 6)).toEqual({ status: "invalid", field: "score" });
    expect(await submit(s.token, 3, "x".repeat(501))).toEqual({ status: "invalid", field: "comment" });
    // review (LOW): every control character goes (a tab, an escape, a bell, a DEL), the invisible class too, a line break stays
    expect(
      await submit(s.token, 2, `  התגובה${String.fromCharCode(9)}${String.fromCharCode(27)} איטית${String.fromCharCode(8207)}${String.fromCharCode(7)}${String.fromCharCode(127)}\nמאוד  `),
    ).toEqual({ status: "saved" });
    expect(await submit(s.token, 5, "שוב")).toEqual({ status: "answered" });
    expect(await page(s.token)).toMatchObject({ status: "answered" });
    const rows = await asUser(member.id, async (q) =>
      (await q<{ score: number; comment: string | null }>("select r.score, c.comment from public.ticket_survey_responses r left join public.ticket_survey_comments c on c.response_id = r.id where r.ticket_id = $1", [s.ticket])).rows,
    );
    expect(rows).toEqual([{ score: 2, comment: "התגובה איטית\nמאוד" }]);
    expect(await status(owner, s.ticket)).toMatchObject({ state: "answered" });
    expect(await asAdmin((q) => count(q, "select 1 from public.audit_log where organization_id = $1 and changes::text like '%התגובה איטית%'", [org]))).toBe(0);
    expect(await asUser(outsider.id, (q) => count(q, "select 1 from public.ticket_survey_responses where organization_id = $1", [org]))).toBe(0);
    expect((await pgError(asUser(owner.id, (q) => q("update public.ticket_survey_responses set score = 5 where ticket_id = $1", [s.ticket])))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("delete from public.ticket_survey_comments")))).code).toBe("42501");
    expect((await compose(s.request.job_id as string)).refused).toBe("survey_answered");
    // a privacy erasure empties the comment (the score stays)
    await asAdmin((q) => q("select app.tickets_erase($1, 'contacts', $2)", [org, s.contact]));
    expect(await asAdmin(async (q) => (await q<{ comment: string | null; erased: boolean }>("select c.comment, c.erased_at is not null as erased from public.ticket_survey_comments c join public.ticket_survey_responses r on r.id = c.response_id where r.ticket_id = $1", [s.ticket])).rows[0])).toEqual({ comment: null, erased: true });
    // a viewer reads it like the ticket
    expect(await asUser(viewer.id, (q) => count(q, "select 1 from public.ticket_survey_responses where ticket_id = $1", [s.ticket]))).toBe(1);
  });

  it("limits after the lookup: 60 per sender and 120 per link in 10 minutes, page and submit together", async () => {
    const s = await surveyed();
    for (let i = 0; i < 59; i += 1) await page(s.token);
    await submit(s.token, 9);
    expect(await page(s.token)).toEqual({ rate_limited: true });
    expect(await submit(s.token, 4)).toEqual({ rate_limited: true });
    // another sender still reads it; it must not share IP_A's (full) bucket of this request (1,024 buckets keyed by the
    // random request id, so a fixed second hash would collide about once in 1,024 runs)
    const bucketOf = (h: string) =>
      asAdmin(async (q) =>
        (await q<{ b: number }>("select (((hashtextextended(app.ticket_survey_link_sender($1, $2), 0) % 1024) + 1024) % 1024)::int as b", [s.request.id, h]))
          .rows[0].b,
      );
    const fullBucket = await bucketOf(IP_A);
    let other = "b".repeat(64);
    for (let i = 0; (await bucketOf(other)) === fullBucket; i++) other = createHash("sha256").update(`csat-other-${i}`).digest("hex");
    expect((await page(s.token, other)).status).toBe("open");
    await asAdmin((q) => q("update app.ticket_survey_requests set window_count = 120 where id = $1", [s.request.id]));
    expect(await page(s.token, "c".repeat(64))).toEqual({ rate_limited: true });
    const kept = await asAdmin(async (q) => (await q<{ cols: string[] }>("select array_agg(column_name::text order by column_name) cols from information_schema.columns where table_schema = 'app' and table_name = 'ticket_survey_link_view_counts'")).rows[0].cols);
    expect(kept).toEqual(["bucket", "request_id", "views", "window_start"]);
  });

  it("owner (1042) ב: a score of 1..2 tells the ticket's handler once (else owners and admins); nothing for 3..5", async () => {
    const TITLE = "סקר שביעות רצון: התקבל ציון נמוך";
    const notices = (t: string) =>
      asAdmin(async (q) =>
        (
          await q<{ user_id: string; type: string; title: string; body: string; entity_type: string }>(
            "select user_id, type, title, body, entity_type from public.notifications where organization_id = $1 and entity_id = $2 and title = $3 order by user_id",
            [org, t, TITLE],
          )
        ).rows,
      );
    const handler = await addMember(org, owner.id, "member", "csat-handler");
    const giveTo = (t: string, u: U) => asAdmin((q) => q("update public.tickets set owner_id = $2 where id = $1", [t, u.id]));
    const numberOf = (t: string) => asAdmin(async (q) => (await q<{ n: string }>("select number::text as n from public.tickets where id = $1", [t])).rows[0].n);

    // a score of 1: the handler alone, with the ticket's number and the score only (never the comment, subject or name)
    const low = await surveyed();
    await giveTo(low.ticket, handler);
    expect(await submit(low.token, 1, "השירות היה גרוע, דנה כהן כועסת")).toEqual({ status: "saved" });
    const sent = await notices(low.ticket);
    expect(sent).toEqual([
      { user_id: handler.id, type: "system", title: TITLE, body: `פנייה #${await numberOf(low.ticket)}: ציון 1 מתוך 5.`, entity_type: "ticket" },
    ]);
    for (const word of ["גרוע", "דנה", "כהן", "המדפסת"]) expect(sent[0].body + sent[0].title).not.toContain(word);
    // once: the ticket's answer is taken, a second submit tells no one again
    expect(await submit(low.token, 2)).toEqual({ status: "answered" });
    expect(await notices(low.ticket)).toHaveLength(1);

    // a score of 2 whose handler can no longer take it: the active owners and admins
    const admin = await addMember(org, owner.id, "admin", "csat-admin");
    const gone = await addMember(org, owner.id, "member", "csat-gone");
    const fallback = await surveyed();
    await giveTo(fallback.ticket, gone);
    await asAdmin((q) => q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [org, gone.id]));
    expect(await submit(fallback.token, 2)).toEqual({ status: "saved" });
    expect((await notices(fallback.ticket)).map((r) => r.user_id).sort()).toEqual([owner.id, admin.id].sort());

    // 3..5: nothing
    for (const score of [3, 4, 5]) {
      const fine = await surveyed();
      await giveTo(fine.ticket, handler);
      expect(await submit(fine.token, score)).toEqual({ status: "saved" });
      expect(await notices(fine.ticket), String(score)).toHaveLength(0);
    }
    // nobody calls the notice but the submit
    expect((await pgError(asUser(owner.id, (q) => q("select app.ticket_survey_low_score_notice($1, $2, 1)", [org, low.ticket])))).code).toBe("42501");
  });

  it("owner (1065) ב: the survey line goes to whoever reads the ticket by its select policies, a share or deputy reader of its customer too, never wider", async () => {
    await setFeatures(org, { record_sharing: true });
    const handler = await addMember(org, owner.id, "member", "csat-share");
    const deputy = await addMember(org, owner.id, "member", "csat-deputy");
    const away = await addMember(org, owner.id, "member", "csat-away");
    const bystander = await addMember(org, owner.id, "member", "csat-bystander");
    // a customer of the member on leave, with that member's open task on it
    const customer = await asUser(away.id, async (q) =>
      (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id, email) values ($1, 'מיכל', $2, 'michal1065@example.test') returning id", [org, away.id])).rows[0].id,
    );
    await asUser(away.id, (q) => q("insert into public.tasks (organization_id, title, contact_id, owner_id) values ($1, 'לחזור', $2, $3)", [org, customer, away.id]));
    // a closed ticket of that customer, one made by each reader and owned by the business owner (tickets_select lets its
    // creator read it; the customer limit then needs the customer, since the reader is not the ticket's owner)
    const ticketOf = async (u: U) => {
      const t = await ticket(customer);
      await asAdmin(async (q) => {
        await q("set local session_replication_role = replica");
        await q("update public.tickets set created_by = $2, owner_id = $3 where id = $1", [t, u.id, owner.id]);
      });
      await close(t);
      return t;
    };
    const shared = await ticketOf(handler);
    const deputed = await ticketOf(deputy);
    const door = (u: U, t: string) => asUser(u.id, async (q) => (await q<{ r: R | null }>("select app.ticket_survey_status_of($1, $2) as r", [org, t])).rows[0].r);
    const reads = (u: U, t: string) => asUser(u.id, (q) => count(q, "select 1 from public.tickets where id = $1", [t]));
    /** The door answers exactly when the ticket's select policies let the caller read it. */
    const same = async (u: U, t: string, expected: boolean) => {
      expect(await reads(u, t), `${u.email} reads`).toBe(expected ? 1 : 0);
      if (expected) expect(await door(u, t), u.email).not.toBeNull();
      else expect(await door(u, t), u.email).toBeNull();
    };
    await asAdmin((q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    try {
      // the ticket is theirs but the customer is not: neither the ticket nor its line
      await same(handler, shared, false);
      await same(deputy, deputed, false);
      // a REC-12 share of the customer: the ticket and its line
      await asUser(owner.id, (q) => q("insert into public.record_shares (organization_id, contact_id, user_id, level) values ($1, $2, $3, 'view')", [org, customer, handler.id]));
      await same(handler, shared, true);
      // an HEB-08 deputy of the member on leave: the ticket and its line
      await asAdmin((q) =>
        q("insert into public.member_leaves (organization_id, user_id, starts_on, ends_on, kind, deputy_id) values ($1, $2, current_date - 1, current_date + 1, 'vacation', $3)", [org, away.id, deputy.id]),
      );
      await same(deputy, deputed, true);
      // a member who reads neither the ticket nor the customer: nothing; the share holder does not reach another's ticket
      await same(bystander, shared, false);
      await same(handler, deputed, false);
    } finally {
      await asAdmin((q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
    }
  });

  it("an English customer gets only the English template (HEB-07); the other business is untouched; no client calls the server's parts", async () => {
    const s = await surveyed({ locale: "en" });
    const tpl = await asAdmin(async (q) => (await q<{ locale: string }>("select locale from public.message_templates where id = $1", [s.request.template_id])).rows[0]);
    expect(tpl.locale).toBe("en");
    expect(String(s.answer.text)).toContain("how our handling was");
    expect((await page(s.token)).locale).toBe("en");
    for (const sql of ["select app.ticket_survey_link_issue($1, null)", "select app.seed_ticket_survey_templates($1)"]) {
      expect((await pgError(asUser(owner.id, (q) => q(sql, [org])))).code).toBe("42501");
    }
    expect(await asAdmin((q) => count(q, "select 1 from app.ticket_survey_requests where organization_id = $1", [otherOrg]))).toBe(0);
  });
});

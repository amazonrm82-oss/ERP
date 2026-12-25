import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CONSENT_CONFIRMATION_WORDING_VERSION, DEFAULT_CONSENT_CONFIRMATION_TEMPLATES } from "../../src/features/message-templates/templates";

import { asAdmin, asService, asUser, closePool, count, createOrg, createUser, insertLead, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = Record<string, unknown>;
type Page = { channel: string; full: boolean; confirm: boolean; channels: { channel: string; state: string; can_turn_on: boolean }[] };

/**
 * CAP-07 double opt-in (owner's answer (3) א): a public-form tick on a locked address (awaiting_confirmation, 020975) sends ONE
 * service confirmation message (its own type consent_confirm, owner (888) ב, notice_kind consent_confirmation) whose CNS-10
 * link turns the channel on by the 'granted' copy of the awaiting entry. Lifted (owner (889) ב): only the person's own
 * opt-outs (the unsubscribe link and the preferences page) and their own unsubscribe-link entries; never: an opt-out staff
 * typed, an import's denial, a "הסר" reply, any other blocklist entry or an erasure block.
 */
describe("double opt-in of an awaiting consent (CAP-07)", () => {
  let owner: U, outsider: U;
  let org: string, otherOrg: string;
  let priorKey: string | null = null;
  let n = 0;
  const SITE = "https://mexuz.test";
  const WORDING = "אני מאשר/ת לקבל עדכונים ופרסומות באימייל מהעסק. אפשר לבטל את ההסכמה בכל עת.";

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const lead = (fields: Record<string, unknown>) => insertLead(owner.id, org, { full_name: `דנה ${++n}`, ...fields });
  // the person's own opt-out by default (the unsubscribe link: source 'unsubscribe', method 'קישור הסרה'), the only kind a
  // confirmation lifts (owner (889) ב)
  const optOut = (o: string, leadId: string, channel: string, source = "unsubscribe", method = "קישור הסרה") =>
    asAdmin((q) =>
      q("insert into public.consents (organization_id, lead_id, channel, state, source, method) values ($1, $2, $3, 'withdrawn', $4, $5)", [o, leadId, channel, source, method]),
    );
  const awaiting = (o: string, leadId: string, channel: string) =>
    asAdmin(async (q) =>
      (
        await one<{ id: string }>(
          q,
          `insert into public.consents (organization_id, lead_id, channel, state, source, method, wording, wording_version)
           values ($1, $2, $3, 'awaiting_confirmation', 'form', 'טופס: צור קשר', $4, 'form-draft-1') returning id`,
          [o, leadId, channel, WORDING],
        )
      ).id,
    );
  const decision = (consent: string) =>
    asAdmin(async (q) =>
      one<{ id: string; outcome: string; job_id: string | null; job_channel: string | null; channel: string; confirmed_at: string | null }>(
        q,
        "select id, outcome, job_id, job_channel, channel, confirmed_at from app.consent_confirmations where consent_id = $1",
        [consent],
      ),
    );
  const jobOf = (job: string) =>
    asAdmin(async (q) => one<{ payload: Record<string, unknown>; status: string; created_at: string }>(q, "select payload, status, created_at from app.jobs where id = $1", [job]));
  const hold = (job: string) =>
    asAdmin(async (q) =>
      (
        await one<{ lease_id: string }>(
          q,
          `with l as (select gen_random_uuid() as id)
           update app.jobs j set status = 'running', lease_id = l.id, send_checked_lease = l.id, usage_counted = true, attempts = 1,
                                 locked_until = now() + interval '5 minutes', composed_lease = null
             from l where j.id = $1 returning j.lease_id`,
          [job],
        )
      ).lease_id,
    );
  const composeEmail = async (job: string) => {
    const l = await hold(job);
    return asService(async (q) => (await one<{ r: Answer }>(q, "select public.email_job_compose($1, $2, $3) as r", [job, l, SITE])).r);
  };
  const composeSms = async (job: string) => {
    const l = await hold(job);
    return asAdmin(async (q) => (await one<{ r: Answer }>(q, "select app.sms_compose_core($1, $2, $3) as r", [job, l, SITE])).r);
  };
  const tokenOf = (text: string) => {
    const m = /\/f\/prefs\/([A-Za-z0-9_-]{64})/.exec(text);
    if (!m) throw new Error(`no confirmation link in: ${text}`);
    return m[1];
  };
  const read = (token: string) => asService(async (q) => (await one<{ r: Page }>(q, "select public.consent_preferences_public($1, null) as r", [token])).r);
  const turnOn = (token: string, channel: string) =>
    asService(
      async (q) =>
        (await one<{ r: { results: { channel: string; result: string }[] } }>(q, "select public.consent_preferences_submit($1, 'preferences', $2, null) as r", [token, JSON.stringify([{ channel, on: true }])]))
          .r.results[0].result,
    );
  const suppressed = (o: string, channel: string, address: string) =>
    asService(async (q) => (await one<{ s: boolean | null }>(q, "select app.consent_suppressed($1, $2, $3) as s", [o, channel, address])).s);

  beforeAll(async () => {
    owner = await createUser("doi-owner");
    org = await createOrg(owner.id, "עסק האישורים");
    outsider = await createUser("doi-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = $2 where organization_id = any($1::uuid[])", [[org, otherOrg], JSON.stringify({ sms: true })]);
      await q("update public.organizations set phone = '03-5550000' where id = any($1::uuid[])", [[org, otherOrg]]);
      priorKey = (await q<{ v: string }>("select value as v from app.settings where key = 'consent_hash_key'")).rows[0]?.v ?? null;
      await q("insert into app.settings (key, value) values ('consent_hash_key', 'doi-key') on conflict (key) do update set value = excluded.value");
    });
  });

  afterAll(async () => {
    await asAdmin(async (q) => {
      if (priorKey === null) await q("delete from app.settings where key = 'consent_hash_key'");
      else await q("update app.settings set value = $1 where key = 'consent_hash_key'", [priorKey]);
    });
  });

  it("the new tables and functions have no grants; the payload key goes only with consent_confirm (and it with the key)", async () => {
    for (const table of ["app.consent_confirmations", "app.consent_confirmation_template_seeds"]) {
      for (const role of ["anon", "authenticated", "service_role"]) {
        expect(await asAdmin(async (q) => (await one<{ p: boolean }>(q, "select has_table_privilege($1, $2, 'select') as p", [role, table])).p), `${role} ${table}`).toBe(false);
      }
    }
    for (const fn of [
      "app.consent_confirmation_queue(uuid)",
      "app.consent_confirmation_ok(uuid, uuid, uuid, uuid, text)",
      "app.consent_confirmation_confirm(uuid, uuid, uuid, uuid, text)",
      "app.consent_confirmation_link_issue(uuid, uuid)",
      "app.consent_confirmation_refusal(uuid, app.jobs, uuid, uuid, public.message_templates)",
      "app.consent_confirmation_requeue_no_key(integer)",
    ]) {
      for (const role of ["anon", "authenticated", "service_role"]) {
        expect(await asAdmin(async (q) => (await one<{ p: boolean }>(q, "select has_function_privilege($1, $2::regprocedure, 'execute') as p", [role, fn])).p), `${role} ${fn}`).toBe(false);
      }
    }
    const ok = (payload: unknown) => asAdmin(async (q) => (await one<{ ok: boolean }>(q, "select app.job_payload_ok('message.send', $1) as ok", [JSON.stringify(payload)])).ok);
    const id = "00000000-0000-4000-8000-000000000001";
    expect(await ok({ channel: "email", message_type: "consent_confirm", lead_id: id, consent_confirmation_id: id })).toBe(true);
    expect(await ok({ channel: "sms", message_type: "consent_confirm", contact_id: id, consent_confirmation_id: id })).toBe(true);
    expect(await ok({ channel: "email", message_type: "marketing", lead_id: id, consent_confirmation_id: id })).toBe(false);
    expect(await ok({ channel: "email", message_type: "requested_document", lead_id: id, consent_confirmation_id: id })).toBe(false);
    expect(await ok({ channel: "email", message_type: "consent_confirm", lead_id: id })).toBe(false);
    expect(await ok({ channel: "whatsapp", message_type: "consent_confirm", lead_id: id, consent_confirmation_id: id })).toBe(false);
    expect(await ok({ channel: "email", message_type: "consent_confirm", contact_id: id, consent_confirmation_id: id, document_id: id })).toBe(false);
    expect(await ok({ channel: "email", message_type: "consent_confirm", lead_id: id, consent_confirmation_id: "x" })).toBe(false);
    // a service type of its own (owner (888) ב), and the service-first index rebuilt for it
    expect(await asAdmin(async (q) => (await one<{ s: boolean; a: boolean }>(q, "select 'consent_confirm' = any (app.service_message_types()) as s, 'consent_confirm' = any (app.message_types()) as a")).s)).toBe(true);
  });

  it("a business never creates a template of the type, never converts one to it or away from it", async () => {
    const attempt = (sql: string, params: unknown[]) =>
      asUser(owner.id, (q) => q(sql, params)).then(
        () => null,
        (e: { code?: string; constraint?: string }) => e.constraint ?? e.code ?? "error",
      );
    expect(
      await attempt("insert into public.message_templates (organization_id, name, channel, message_type, body) values ($1, 'שלי', 'sms', 'consent_confirm', 'לאישור: {קישור לאישור}')", [org]),
    ).toBe("message_templates_consent_confirm_mark");
    const mine = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.message_templates (organization_id, name, channel, message_type, body) values ($1, 'רגילה', 'sms', 'requested_document', 'שלום {שם פרטי}') returning id", [org])).id,
    );
    expect(await attempt("update public.message_templates set message_type = 'consent_confirm' where id = $1", [mine])).toBe("message_templates_consent_confirm_mark");
    // the system's own template keeps its type
    await asAdmin((q) => q("select app.seed_consent_confirmation_templates($1)", [org]));
    const seeded = await asAdmin(async (q) => (await one<{ id: string }>(q, "select id from public.message_templates where organization_id = $1 and notice_kind = 'consent_confirmation' and channel = 'sms'", [org])).id);
    expect(await attempt("update public.message_templates set message_type = 'requested_document' where id = $1", [seeded])).toBe("message_templates_consent_confirm_mark");
    expect(await asAdmin(async (q) => (await one<{ t: string }>(q, "select message_type as t from public.message_templates where id = $1", [seeded])).t)).toBe("consent_confirm");
  });

  it("an opted-out email ticked on a form gets ONE confirmation email; confirming writes the 'granted' copy and lifts the opt-out", async () => {
    const id = await lead({ email: "dana1@example.test" });
    await optOut(org, id, "email");
    expect(await suppressed(org, "email", "dana1@example.test")).toBe(true);
    const consent = await awaiting(org, id, "email");
    const row = await decision(consent);
    expect(row).toMatchObject({ outcome: "queued", job_channel: "email", channel: "email" });
    const job = await jobOf(row.job_id!);
    expect(Object.keys(job.payload).sort()).toEqual(["channel", "consent_confirmation_id", "event_at", "lead_id", "message_type", "template_id"]);
    expect(job.payload).toMatchObject({ channel: "email", message_type: "consent_confirm", lead_id: id, consent_confirmation_id: row.id });
    // valid 30 days from the tick
    const days = await asAdmin(async (q) =>
      (await one<{ d: number }>(q, "select extract(epoch from ($1::timestamptz - c.created_at)) / 86400 as d from public.consents c where c.id = $2", [job.payload.event_at, consent])).d,
    );
    expect(Math.round(Number(days))).toBe(30);
    // the templates were seeded once per channel (DRAFT wording)
    const templates = await asAdmin(async (q) =>
      (
        await q<{ name: string; channel: string; subject: string | null; body: string; wording_version: string; message_type: string }>(
          "select name, channel, subject, body, wording_version, message_type from public.message_templates where organization_id = $1 and notice_kind = 'consent_confirmation' and locale is distinct from 'en' order by channel",
          [org],
        )
      ).rows,
    );
    expect(templates).toEqual(
      [...DEFAULT_CONSENT_CONFIRMATION_TEMPLATES]
        .sort((a, b) => a.channel.localeCompare(b.channel))
        .map((t) => ({ name: t.name, channel: t.channel, subject: t.subject, body: t.body, wording_version: CONSENT_CONFIRMATION_WORDING_VERSION, message_type: t.messageType })),
    );
    // the queue's own check sends it (a service type to an address opted out of marketing)
    const lease = await asAdmin(async (q) =>
      (await one<{ l: string }>(q, "update app.jobs set status = 'running', lease_id = gen_random_uuid(), locked_until = now() + interval '5 minutes', attempts = 1 where id = $1 returning lease_id as l", [row.job_id])).l,
    );
    const may = await asService(async (q) =>
      (await one<{ r: { may_send: boolean; reason?: string; retry?: boolean } }>(q, "select public.job_message_may_send($1, $2) as r", [row.job_id, lease])).r,
    );
    // never refused for consent: it goes now, or waits for the business's sending hours (a service type keeps the window)
    expect(may.may_send || (may.retry === true && may.reason === "sending_hours"), JSON.stringify(may)).toBe(true);
    // the composer mints the link last, makes it clickable, adds no marketing envelope or unsubscribe header
    const answer = await composeEmail(row.job_id!);
    expect(answer.refused).toBeUndefined();
    expect(answer.to).toBe("dana1@example.test");
    const token = tokenOf(answer.text as string);
    expect(answer.links).toEqual([`${SITE}/f/prefs/${token}`]);
    expect(answer.list_unsubscribe ?? null).toBeNull();
    expect(answer.subject as string).not.toContain("פרסומת");
    expect(
      await asAdmin(async (q) =>
        (await one<{ c: string | null }>(q, "select confirm_consent_id::text as c from app.consent_preference_tokens where token_hash = encode(sha256(convert_to($1, 'UTF8')), 'hex')", [token])).c,
      ),
    ).toBe(consent);
    // the page says it is a confirmation, the channel may be turned on
    const page = await read(token);
    expect(page).toMatchObject({ channel: "email", full: true, confirm: true });
    expect(page.channels).toEqual([{ channel: "email", state: "out", can_turn_on: true }]);
    expect(await turnOn(token, "email")).toBe("saved");
    const copy = await asAdmin(async (q) =>
      one<{ state: string; source: string; method: string; wording: string; wording_version: string; same_time: boolean; same_hash: boolean }>(
        q,
        `select g.state, g.source, g.method, g.wording, g.wording_version, g.created_at = a.created_at as same_time,
                g.address_hash = a.address_hash as same_hash
           from public.consents g join public.consents a on a.id = g.copied_from where g.copied_from = $1`,
        [consent],
      ),
    );
    expect(copy).toEqual({ state: "granted", source: "form", method: "אישור כפול: טופס: צור קשר", wording: WORDING, wording_version: "form-draft-1", same_time: true, same_hash: true });
    expect(await suppressed(org, "email", "dana1@example.test")).toBe(false);
    expect((await decision(consent)).outcome).toBe("confirmed");
    // a second press changes nothing; the page no longer asks
    expect(await turnOn(token, "email")).toBe("unchanged");
    expect((await read(token)).confirm).toBe(false);
    expect(await asAdmin((q) => count(q, "select 1 from public.consents where copied_from = $1", [consent]))).toBe(1);
  });

  it("the person's own opt-outs are lifted (a link entry marked resubscribed); staff's, an import's and an owner's blocklist entry never", async () => {
    const id = await lead({ email: "dana2@example.test" });
    // the person's own unsubscribe through a link (the blocklist's unsubscribe_link entry and a withdrawn entry)
    const link = await asAdmin(async (q) => (await one<{ id: string }>(q, "insert into app.consent_preference_links (organization_id, lead_id, channel, token_hash) values ($1, $2, 'email', repeat('a', 64)) returning id", [org, id])).id);
    await asAdmin(async (q) => {
      const hash = (await one<{ h: string }>(q, "select app.consent_address_hash($1, 'email', 'dana2@example.test', 1::smallint) as h", [org])).h;
      await q("select app.consent_preference_withdraw($1, $2, 'email', $3, 'unsubscribe', 'קישור הסרה')", [org, link, hash]);
    });
    const consent = await awaiting(org, id, "email");
    const row = await decision(consent);
    expect(row.outcome).toBe("queued");
    const token = tokenOf((await composeEmail(row.job_id!)).text as string);
    expect(await turnOn(token, "email")).toBe("saved");
    expect(await suppressed(org, "email", "dana2@example.test")).toBe(false);
    expect(
      await asAdmin(async (q) =>
        (await one<{ r: string }>(q, "select removed_reason as r from public.consent_blocklist where organization_id = $1 and reason = 'unsubscribe_link' order by created_at desc limit 1", [org])).r,
      ),
    ).toBe("resubscribed");

    // owner (889) ב: an opt-out staff typed, or an import's denial, is never lifted by a confirmation
    for (const [email, source, method] of [["staff@example.test", "manual", "ביקשה בטלפון"], ["imported@example.test", "import", "ייבוא"]] as const) {
      const r = await lead({ email });
      await asAdmin((q) =>
        q(
          `insert into public.consents (organization_id, lead_id, channel, state, source, method) values ($1, $2, 'email', $3, $4, $5)`,
          [org, r, source === "import" ? "denied" : "withdrawn", source, method],
        ),
      );
      expect(await decision(await awaiting(org, r, "email")), source).toMatchObject({ outcome: "not_liftable", job_id: null });
    }
    // a "הסר" reply the person typed (SMS or WhatsApp) is source 'unsubscribe' too, but never the person's own link: not lifted
    for (const [phone, channel, method] of [["0527770031", "sms", 'תשובת "הסר" ב-SMS'], ["0527770032", "whatsapp", 'תשובת "הסר" ב-WhatsApp']] as const) {
      const r = await lead({ phone });
      await optOut(org, r, channel, "unsubscribe", method);
      expect(await decision(await awaiting(org, r, channel)), method).toMatchObject({ outcome: "not_liftable", job_id: null });
    }
    // the person's own opt-out on the preferences page is lifted like the link's
    const prefs = await lead({ email: "prefs@example.test" });
    await optOut(org, prefs, "email", "preferences", "דף ההעדפות");
    expect((await decision(await awaiting(org, prefs, "email"))).outcome).toBe("queued");

    const listed = await lead({ email: "dana3@example.test" });
    await asUser(owner.id, (q) => q("select public.consent_blocklist_add($1, 'email', array['dana3@example.test'], 'person_request')", [org]));
    const blocked = await awaiting(org, listed, "email");
    expect(await decision(blocked)).toMatchObject({ outcome: "not_liftable", job_id: null });
  });

  it("an erasure block is not lifted; an opt-out written after the tick closes the confirmation", async () => {
    const erased = await lead({ email: "dana4@example.test" });
    await optOut(org, erased, "email", "erasure", null as unknown as string);
    const e = await awaiting(org, erased, "email");
    expect((await decision(e)).outcome).toBe("not_liftable");

    const later = await lead({ email: "dana5@example.test" });
    await optOut(org, later, "email");
    const consent = await awaiting(org, later, "email");
    const row = await decision(consent);
    expect(row.outcome).toBe("queued");
    await optOut(org, later, "email", "manual", "ביקשה שוב להסיר");
    expect((await composeEmail(row.job_id!)).refused).toBe("confirmation_closed");
  });

  it("one confirmation per address a business day; past 30 days the link no longer confirms", async () => {
    const first = await lead({ email: "same@example.test" });
    const second = await lead({ email: "same@example.test" });
    await optOut(org, first, "email");
    const a = await awaiting(org, first, "email");
    const b = await awaiting(org, second, "email");
    expect((await decision(a)).outcome).toBe("queued");
    expect(await decision(b)).toMatchObject({ outcome: "capped", job_id: null });

    const old = await lead({ email: "old@example.test" });
    await optOut(org, old, "email");
    const consent = await awaiting(org, old, "email");
    const row = await decision(consent);
    const token = tokenOf((await composeEmail(row.job_id!)).text as string);
    expect((await read(token)).confirm).toBe(true);
    // the tick moved back 31 days (the register is append-only for every writer; the test steps around its triggers)
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.consents set created_at = created_at - interval '31 days' where id = $1", [consent]);
    });
    // no longer a confirmation: the page says nothing of it and pressing writes no copy of the form's consent (the person's own
    // unsubscribe may still be turned back on by CNS-10's own rule, as a 'preferences' grant)
    expect((await read(token)).confirm).toBe(false);
    await turnOn(token, "email");
    expect(await asAdmin((q) => count(q, "select 1 from public.consents where copied_from = $1", [consent]))).toBe(0);
  });

  it("a WhatsApp or SMS consent is confirmed by SMS, with a token of the consent's own channel; no SMS room = nothing sent", async () => {
    const id = await lead({ phone: "0521234567" });
    await optOut(org, id, "whatsapp");
    expect((await decision(await awaiting(org, id, "whatsapp"))).outcome).toBe("no_sms");

    await asAdmin((q) => q("select app.sms_balance_move($1, 'grant', 5000, null, 5000, null, null)", [org]));
    const other = await lead({ phone: "0521234568" });
    await optOut(org, other, "whatsapp");
    const consent = await awaiting(org, other, "whatsapp");
    const row = await decision(consent);
    expect(row).toMatchObject({ outcome: "queued", job_channel: "sms", channel: "whatsapp" });
    const answer = await composeSms(row.job_id!);
    expect(answer.refused).toBeUndefined();
    expect(answer.to).toBe("+972521234568");
    const token = tokenOf(answer.text as string);
    const page = await read(token);
    expect(page).toMatchObject({ channel: "whatsapp", confirm: true });
    expect(await turnOn(token, "whatsapp")).toBe("saved");
    expect(await suppressed(org, "whatsapp", "+972521234568")).toBe(false);
  });

  it("a real public-form tick on a locked address queues the confirmation; a failure inside the queue never fails the intake", async () => {
    const form = await asUser(owner.id, async (q) =>
      (
        await one<{ token: string }>(
          q,
          "insert into public.forms (organization_id, name, owner_id, marketing_consent_channels) values ($1, 'טופס דיוור', $2, '{email,sms}') returning token",
          [org, owner.id],
        )
      ).token,
    );
    const submit = (q: Query, payload: Record<string, unknown>) =>
      one<{ r: Record<string, unknown> }>(q, "select public.intake_submit($1, 'form', $2, null, null, false) as r", [form, JSON.stringify(payload)]);
    const id = await lead({ email: "tick@example.test", phone: "0527770001" });
    await optOut(org, id, "email");
    const r = (await asService((q) => submit(q, { full_name: "דנה", phone: "052-7770001", email: "tick@example.test", marketing_consent: ["email"] }))).r;
    // a repeat inquiry of the existing lead (matched by its phone and email)
    expect(["accepted", "duplicate"]).toContain(r.status);
    const consent = await asAdmin(async (q) =>
      (await one<{ id: string }>(q, "select id from public.consents where lead_id = $1 and state = 'awaiting_confirmation' and channel = 'email'", [id])).id,
    );
    expect(await decision(consent)).toMatchObject({ outcome: "queued", job_channel: "email" });

    // the queue function missing (any failure inside it): the intake still answers and keeps the awaiting entry, nothing decided
    const other = await lead({ email: "tick2@example.test", phone: "0527770002" });
    await optOut(org, other, "email");
    const seen = await asAdmin(async (q) => {
      await q("alter function app.consent_confirmation_queue(uuid) rename to consent_confirmation_queue_hidden");
      const answer = (await submit(q, { full_name: "דנה", phone: "052-7770002", email: "tick2@example.test", marketing_consent: ["email"] })).r;
      const awaitingRows = await count(q, "select 1 from public.consents where lead_id = $1 and state = 'awaiting_confirmation'", [other]);
      const decided = await count(q, "select 1 from app.consent_confirmations c join public.consents x on x.id = c.consent_id where x.lead_id = $1", [other]);
      // roll the rename (and the rest) back
      throw Object.assign(new Error("rollback"), { seen: { status: answer.status, awaitingRows, decided } });
    }).catch((e: { seen?: unknown }) => e.seen);
    expect(seen).toMatchObject({ awaitingRows: 1, decided: 0 });
    expect(["accepted", "duplicate"]).toContain((seen as { status: string }).status);
  });

  it("never confirmed: an owner's entry on 'all', an SMS or WhatsApp 'הסר' reply, an entry waiting for its hash", async () => {
    const all = await lead({ email: "all@example.test" });
    await asUser(owner.id, (q) => q("select public.consent_blocklist_add($1, 'all', array['all@example.test'], 'person_request')", [org]));
    expect((await decision(await awaiting(org, all, "email"))).outcome).toBe("not_liftable");

    for (const [n2, channel, reason] of [["0527770011", "sms", "sms_reply"], ["0527770012", "whatsapp", "whatsapp_reply"]] as const) {
      const id = await lead({ phone: n2 });
      await asAdmin((q) =>
        q(
          "insert into public.consent_blocklist (organization_id, kind, channel, address_hash, reason) values ($1, 'phone', $2, app.consent_address_hash($1, 'phone', $3, 1::smallint), $4)",
          [org, channel, `+972${n2.slice(1)}`, reason],
        ),
      );
      expect((await decision(await awaiting(org, id, channel))).outcome, reason).toBe("not_liftable");
    }

    const pending = await lead({ email: "pending@example.test" });
    await optOut(org, pending, "email");
    await asAdmin((q) => q("insert into public.consent_blocklist (organization_id, kind, channel, address_hash, reason) values ($1, 'email', 'email', null, 'other')", [org]));
    try {
      expect((await decision(await awaiting(org, pending, "email"))).outcome).toBe("not_liftable");
    } finally {
      await asAdmin((q) => q("update public.consent_blocklist set removed_at = now(), removed_reason = 'other' where organization_id = $1 and address_hash is null and removed_at is null", [org]));
    }
  });

  it("a newer token of the link, another channel's token or another record's never confirms; a changed address mints nothing", async () => {
    const id = await lead({ email: "newer@example.test", phone: "0527770021" });
    await optOut(org, id, "email");
    const consent = await awaiting(org, id, "email");
    const row = await decision(consent);
    const token = tokenOf((await composeEmail(row.job_id!)).text as string);
    expect((await read(token)).confirm).toBe(true);
    // a staff link replaces the active token: the confirmation token only unsubscribes now
    const staff = await asUser(owner.id, async (q) => (await one<{ t: string }>(q, "select public.consent_preference_link_create($1, 'lead', $2, 'email') as t", [org, id])).t);
    expect(await read(token)).toMatchObject({ full: false, confirm: false });
    expect(await turnOn(token, "email")).toBe("refused");
    expect((await read(staff)).confirm).toBe(false);
    // another channel's token of the same record, and another record's token
    const sms = await asUser(owner.id, async (q) => (await one<{ t: string }>(q, "select public.consent_preference_link_create($1, 'lead', $2, 'sms') as t", [org, id])).t);
    expect((await read(sms)).confirm).toBe(false);
    const stranger = await lead({ email: "stranger@example.test" });
    await optOut(org, stranger, "email", "manual", "ביקשה בטלפון");
    const theirs = await asUser(owner.id, async (q) => (await one<{ t: string }>(q, "select public.consent_preference_link_create($1, 'lead', $2, 'email') as t", [org, stranger])).t);
    expect(await turnOn(theirs, "email")).toBe("refused");
    expect(await suppressed(org, "email", "newer@example.test")).toBe(true);

    // a marketing message's link replaces the active token too
    const second = await lead({ email: "market@example.test" });
    await optOut(org, second, "email");
    const c2 = await awaiting(org, second, "email");
    const r2 = await decision(c2);
    const t2 = tokenOf((await composeEmail(r2.job_id!)).text as string);
    const job = await asAdmin(async (q) =>
      one<{ id: string; lease_id: string }>(
        q,
        `insert into app.jobs (organization_id, kind, payload, status, lease_id, locked_until)
         values ($1, 'message.send', $2, 'running', gen_random_uuid(), now() + interval '1 minute') returning id, lease_id`,
        [org, JSON.stringify({ channel: "email", lead_id: second, message_type: "marketing" })],
      ),
    );
    await asService((q) => q("select public.consent_preference_link_for_job($1, $2)", [job.id, job.lease_id]));
    await asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null where id = $1", [job.id]));
    expect(await turnOn(t2, "email")).toBe("refused");

    // the address changed after queueing: the link is not minted and the link's active token stays
    const third = await lead({ email: "moved@example.test" });
    await optOut(org, third, "email");
    const r3 = await decision(await awaiting(org, third, "email"));
    const kept = await asUser(owner.id, async (q) => (await one<{ t: string }>(q, "select public.consent_preference_link_create($1, 'lead', $2, 'email') as t", [org, third])).t);
    await asUser(owner.id, (q) => q("update public.leads set email = 'elsewhere@example.test' where id = $1", [third]));
    await asUser(owner.id, (q) => q("update public.leads set email = 'moved@example.test' where id = $1", [third]));
    await asUser(owner.id, (q) => q("update public.leads set email = 'elsewhere@example.test' where id = $1", [third]));
    const issued = await asAdmin(async (q) => (await one<{ t: string | null }>(q, "select app.consent_confirmation_link_issue($1, $2) as t", [org, r3.job_id])).t);
    expect(issued).toBeNull();
    const active = await asAdmin(async (q) =>
      (await one<{ same: boolean }>(q, "select l.token_hash = encode(sha256(convert_to($2, 'UTF8')), 'hex') as same from app.consent_preference_links l where l.lead_id = $1 and l.channel = 'email'", [third, kept])).same,
    );
    expect(active).toBe(true);
  });

  it("the backfill's last step decides no_key entries again: a copy and a decided row stay, past 30 days = not_liftable, a pending blocklist entry is hashed first", async () => {
    const insertAwaiting = (q: Query, leadId: string, copiedFrom: string | null = null) =>
      one<{ id: string }>(
        q,
        `insert into public.consents (organization_id, lead_id, channel, state, source, method, wording, wording_version, copied_from)
         values ($1, $2, 'email', 'awaiting_confirmation', 'form', 'טופס: צור קשר', $3, 'form-draft-1', $4) returning id`,
        [org, leadId, WORDING, copiedFrom],
      ).then((r) => r.id);
    const outcome = (q: Query, consent: string) =>
      one<{ o: string; job: boolean; at: string }>(q, "select outcome as o, job_id is not null as job, updated_at::text as at from app.consent_confirmations where consent_id = $1", [consent]);
    const fresh = await lead({ email: "nokey@example.test" });
    const old = await lead({ email: "nokey-old@example.test" });
    const decided = await lead({ email: "nokey-decided@example.test" });
    const english = await lead({ email: "nokey-en@example.test", preferred_locale: "en" });
    for (const id of [fresh, old, english]) await optOut(org, id, "email");
    await optOut(org, decided, "email", "manual", "ביקשה בטלפון");
    // decided while the key is there: not_liftable (a staff opt-out); the backfill never touches it
    const decidedConsent = await awaiting(org, decided, "email");
    const before = await asAdmin((q) => outcome(q, decidedConsent));
    expect(before.o).toBe("not_liftable");
    // no English template of the kind: an English customer's entry decided again becomes no_template and tells the owners
    await asAdmin((q) => q("delete from public.message_templates where organization_id = $1 and notice_kind = 'consent_confirmation' and locale = 'en'", [org]));
    const seen = await asAdmin(async (q) => {
      await q("update app.settings set value = '' where key = 'consent_hash_key'");
      const a = await insertAwaiting(q, fresh);
      const b = await insertAwaiting(q, old);
      const e = await insertAwaiting(q, english);
      // a copy (a conversion's or a merge's) decides nothing, now or after the backfill
      const copy = await insertAwaiting(q, fresh, a);
      // an unrelated address added to the blocklist while the key is missing waits for its hash
      await q(
        `with b as (insert into public.consent_blocklist (organization_id, kind, channel, address_hash, reason)
                    values ($1, 'email', 'email', null, 'person_request') returning id)
         insert into app.consent_blocklist_pending (entry_id, organization_id, kind, value) select b.id, $1, 'email', 'someone-else@example.test' from b`,
        [org],
      );
      const first = [(await outcome(q, a)).o, (await outcome(q, b)).o, (await outcome(q, e)).o];
      // the tick of b moved back 31 days (the register is append-only for every writer; the test steps around its triggers)
      await q("set local session_replication_role = replica");
      await q("update public.consents set created_at = created_at - interval '31 days' where id = $1", [b]);
      await q("set local session_replication_role = origin");
      await q("update app.settings set value = 'doi-key' where key = 'consent_hash_key'");
      await q("select app.consent_backfill_hashes()");
      const pendingLeft = await count(q, "select 1 from public.consent_blocklist where organization_id = $1 and address_hash is null and removed_at is null", [org]);
      return {
        first,
        a: await outcome(q, a),
        b: (await outcome(q, b)).o,
        e: (await outcome(q, e)).o,
        copyRows: await count(q, "select 1 from app.consent_confirmations where consent_id = $1", [copy]),
        decided: await outcome(q, decidedConsent),
        pendingLeft,
        told: await count(q, "select 1 from app.message_refusal_notices where organization_id = $1 and reason = 'english_missing:consent_confirmation'", [org]),
      };
    });
    expect(seen.first).toEqual(["no_key", "no_key", "no_key"]);
    expect(seen.pendingLeft).toBe(0);
    expect(seen.a).toMatchObject({ o: "queued", job: true });
    expect(seen.b).toBe("not_liftable");
    expect(seen.e).toBe("no_template");
    expect(seen.copyRows).toBe(0);
    expect(seen.decided).toEqual(before);
    expect(seen.told).toBeGreaterThan(0);
  });

  it("the requeue never fails the backfill: a business whose entry fails is a warning, the others go on", async () => {
    const id = await lead({ email: "nokey-fail@example.test" });
    await optOut(org, id, "email");
    const seen = await asAdmin(async (q) => {
      await q("update app.settings set value = '' where key = 'consent_hash_key'");
      const consent = (
        await one<{ id: string }>(
          q,
          `insert into public.consents (organization_id, lead_id, channel, state, source, method, wording, wording_version)
           values ($1, $2, 'email', 'awaiting_confirmation', 'form', 'טופס: צור קשר', $3, 'form-draft-1') returning id`,
          [org, id, WORDING],
        )
      ).id;
      await q("update app.settings set value = 'doi-key' where key = 'consent_hash_key'");
      // the queue function made to fail for this run only (rolled back with the test's transaction)
      await q("alter function app.consent_confirmation_queue(uuid) rename to consent_confirmation_queue_away");
      await q("select app.consent_backfill_hashes()");
      await q("alter function app.consent_confirmation_queue_away(uuid) rename to consent_confirmation_queue");
      return {
        hashed: (await one<{ h: boolean }>(q, "select address_hash is not null as h from public.consents where id = $1", [consent])).h,
        still: (await one<{ o: string }>(q, "select outcome as o from app.consent_confirmations where consent_id = $1", [consent])).o,
      };
    });
    expect(seen).toEqual({ hashed: true, still: "no_key" });
  });

  it("a copy of an awaiting entry (conversion, merge) and another business's entries decide nothing here", async () => {
    const id = await lead({ email: "copy@example.test" });
    await optOut(org, id, "email");
    const consent = await awaiting(org, id, "email");
    const before = await asAdmin((q) => count(q, "select 1 from app.consent_confirmations where organization_id = $1", [org]));
    await asAdmin((q) =>
      q(
        `insert into public.consents (organization_id, lead_id, channel, state, source, method, wording, wording_version, copied_from)
         select organization_id, lead_id, channel, state, source, method, wording, wording_version, id from public.consents where id = $1`,
        [consent],
      ),
    );
    expect(await asAdmin((q) => count(q, "select 1 from app.consent_confirmations where organization_id = $1", [org]))).toBe(before);
    const theirs = await insertLead(outsider.id, otherOrg, { email: "copy@example.test" });
    await optOut(otherOrg, theirs, "email");
    const their = await awaiting(otherOrg, theirs, "email");
    // the other business's confirmation never sees this business's rows (caps and the lift are per business)
    expect((await decision(their)).outcome).toBe("queued");
    expect(
      await asAdmin(async (q) =>
        (await one<{ ok: boolean }>(q, "select app.consent_confirmation_ok($1, $2, l.id, null, c.address_hash) as ok from public.consents c join public.leads l on l.id = c.lead_id where c.id = $2", [org, their])).ok,
      ),
    ).toBe(false);
  });
});

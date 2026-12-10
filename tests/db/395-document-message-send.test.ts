import { createHash, randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { addMember, asAdmin, asMfaUser, asService, asUser, closePool, createOrg, createUser, defaultPipeline, pgError, type Query } from "./helpers";

// DOC-15 part 3 (owner (413) ג and (414) א): document_delivery 'system' = our email sends the customer the document's link, by
// a person from the documents card (public.document_message_send) and automatically when the server records a document the
// invoicing provider issued; 'provider' = the issue request asks the provider to email it and nothing is queued by us. The
// email composer re-judges the document (app.document_message_refusal), fills {מסמך} and mints {קישור למסמך} last, ADDING a
// live link beside the earlier ones (several live links per document, lead's choice by analogy with (385) ב).

const KEY = "test-consent-key";
const SITE = "https://mexuz.test";
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

type U = { id: string; email: string };
type Claimed = { id: string; lease: string };
type Answer = Record<string, unknown>;

afterAll(closePool);

describe("our email sends a document's link (DOC-15 part 3)", () => {
  let owner: U, manager: U, member: U, issuer: U, viewer: U, outsider: U;
  let org: string, otherOrg: string;
  let pipe: { pipelineId: string; stageId: string };
  let n = 0;

  const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
  const contact = (email: string | null, orgId = org, u: U = owner) =>
    asUser(u.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, last_name, email, owner_id) values ($1, 'דנה', 'כהן', $2, $3) returning id", [orgId, email, u.id])).id,
    );
  const doc = (contactId: string | null, opts: { deal?: string | null; type?: string; orgId?: string; u?: U } = {}) =>
    asUser((opts.u ?? owner).id, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.accounting_documents (organization_id, contact_id, deal_id, doc_type, number, doc_date, amount_agorot) values ($1, $2, $3, $4, $5, current_date, 11700) returning id",
          [opts.orgId ?? org, contactId, opts.deal ?? null, opts.type ?? "tax_invoice", `DM-${++n}`],
        )
      ).id,
    );
  // an issue request as app.invoice_issue_open stores it (the payload's send_email and delivery are the stored choice)
  const basePayload = (extra: Record<string, unknown> = {}) => ({
    doc_type: "tax_invoice_receipt", doc_date: new Date().toISOString().slice(0, 10), due_date: null, locale: "he",
    send_email: false, delivery: "system", customer: { name: "דנה כהן" },
    lines: [{ description: "שירות", quantity: 1, unit_price_agorot: 10000, discount_agorot: 0, vat_exempt: false }],
    totals: { net_agorot: 10000, vat_agorot: 1800, total_agorot: 11800, rate_bp: 1800, prices_include_vat: false },
    ...extra,
  });
  const openRequest = (contactId: string, payload: Record<string, unknown>, requester: U = owner, orgId = org) =>
    asAdmin(async (q) => {
      const id = (
        await one<{ id: string }>(
          q,
          `insert into app.invoice_issue_requests (organization_id, idempotency_key, requested_by, provider, source, payload)
           values ($1, gen_random_uuid(), $2, 'fake', jsonb_build_object('kind', 'contact', 'id', $3::uuid, 'contact_id', $3::uuid), $4)
           returning id`,
          [orgId, requester.id, contactId, JSON.stringify(payload)],
        )
      ).id;
      await q("update app.invoice_issue_requests set job_id = app.enqueue_job(organization_id, 'invoice.issue', jsonb_build_object('request_id', id::text), now()) where id = $1", [id]);
      return id;
    });
  // the worker records the provider's answer: public.invoice_issue_record inserts the document (and names its request)
  const recordRequest = async (request: string) => {
    const jobId = (await asAdmin((q) => one<{ j: string }>(q, "select job_id as j from app.invoice_issue_requests where id = $1", [request]))).j;
    const rows = await asService(async (q) => (await one<{ r: Claimed[] }>(q, "select public.claim_jobs(array['invoice.issue'], 100) as r")).r);
    for (const other of rows.filter((x) => x.id !== jobId)) {
      await asService((q) => q("select public.finish_job($1, $2, false, null, false, false)", [other.id, other.lease]));
    }
    const job = rows.find((x) => x.id === jobId) as Claimed;
    expect(job, "invoice job claimed").toBeDefined();
    const answer = await asService(async (q) =>
      (await one<{ r: Answer }>(q, "select public.invoice_issue_record($1, $2, $3) as r", [job.id, job.lease, JSON.stringify({ ok: true, provider_document_id: `fake_${randomUUID()}`, number: `DP-${++n}` })])).r,
    );
    await asService((q) => q("select public.finish_job($1, $2, true, null, false, false)", [job.id, job.lease]));
    expect(answer.status, JSON.stringify(answer)).toBe("issued");
    return answer.document_id as string;
  };
  const providerDoc = async (contactId: string, payload: Record<string, unknown> = basePayload(), requester: U = owner) =>
    recordRequest(await openRequest(contactId, payload, requester));
  const outcomeOf = (document: string) =>
    asAdmin(async (q) => (await q<{ o: string }>("select outcome as o from app.document_messages where document_id = $1", [document])).rows[0]?.o ?? null);
  const NOTICE_TITLE = "מסמך לא נשלח ללקוח";
  const noticesTo = (since: string) =>
    asAdmin(async (q) =>
      (await q<{ user_id: string; body: string }>("select user_id, body from public.notifications where organization_id = $1 and title = $2 and created_at >= $3 order by user_id", [org, NOTICE_TITLE, since])).rows,
    );
  const now = () => asAdmin(async (q) => (await one<{ t: string }>(q, "select clock_timestamp()::text as t")).t);
  const send = (u: U, document: string, orgId = org) =>
    asUser(u.id, async (q) => (await one<{ r: { job_id: string; paused: boolean } }>(q, "select public.document_message_send($1, $2) as r", [orgId, document])).r);
  const queue = (u: U, document: string) =>
    asUser(u.id, async (q) => (await one<{ r: Array<Record<string, unknown>> }>(q, "select public.document_message_queue($1, $2) as r", [org, document])).r);
  const jobsOf = (document: string) =>
    asAdmin(async (q) => (await q<{ id: string; payload: Answer }>("select id, payload from app.jobs where kind = 'message.send' and payload ->> 'document_id' = $1 order by created_at", [document])).rows);
  const prepared = async (job: string): Promise<Claimed> => {
    const rows = await asService(async (q) => (await q<{ r: Claimed[] }>("select public.claim_jobs(array['message.send'], 100) as r")).rows[0].r);
    const claimed = rows.find((r) => r.id === job);
    expect(claimed, "claimed").toBeDefined();
    await asAdmin((q) => q("update app.jobs set send_checked_lease = lease_id, usage_counted = true where id = $1", [job]));
    return claimed as Claimed;
  };
  const compose = (job: Claimed) =>
    asService(async (q) => (await one<{ r: Answer }>(q, "select public.email_job_compose($1, $2, $3) as r", [job.id, job.lease, SITE])).r);
  const page = (token: string) => asService(async (q) => (await one<{ p: Answer }>(q, "select public.document_public($1, null) as p", [token])).p);
  const notFound = async (token: string) => expect((await pgError(page(token))).code).toBe("P0002");
  const delivery = (value: "system" | "provider", orgId = org) =>
    asAdmin((q) =>
      q("insert into public.org_document_settings (organization_id, document_delivery) values ($1, $2) on conflict (organization_id) do update set document_delivery = excluded.document_delivery", [orgId, value]),
    );
  const setFeatures = (orgId: string, features: Record<string, boolean>) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [orgId, JSON.stringify(features)]));
  const FEATURES = { documents: true, payments: true, granular_permissions: true };

  beforeAll(async () => {
    await asAdmin((q) => q("insert into app.settings (key, value) values ('consent_hash_key', $1) on conflict (key) do update set value = excluded.value", [KEY]));
    owner = await createUser("dmsg-owner");
    org = await createOrg(owner.id, "עסק המסמכים");
    manager = await addMember(org, owner.id, "manager", "dmsg-manager");
    member = await addMember(org, owner.id, "member", "dmsg-member");
    issuer = await addMember(org, owner.id, "member", "dmsg-issuer");
    viewer = await addMember(org, owner.id, "viewer", "dmsg-viewer");
    outsider = await createUser("dmsg-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    await setFeatures(org, FEATURES);
    await setFeatures(otherOrg, FEATURES);
    const p = await defaultPipeline(org);
    pipe = { pipelineId: p.pipelineId, stageId: p.stages[0].id };
    await asUser(owner.id, (q) => q("select public.set_member_permissions($1, $2, '{issue_documents}')", [org, issuer.id]));
    await asAdmin((q) => q("update public.org_document_settings set phone = '03-5555555' where organization_id = $1", [org]));
  });
  beforeEach(() => asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null where status in ('queued', 'failed', 'running')")));

  it("a person's send queues one job with ids only, from the business's DRAFT template seeded once", async () => {
    const c = await contact("dana@example.test");
    const d = await doc(c);
    const r = await send(issuer, d);
    const tpl = await asAdmin((q) =>
      q<{ id: string; notice_kind: string; wording_version: string }>("select id, notice_kind, wording_version from public.message_templates where organization_id = $1 and notice_kind = 'document_link' and channel = 'email'", [org]),
    );
    expect(tpl.rows).toHaveLength(1);
    expect(tpl.rows[0].wording_version).toBe("document-link-draft-1");
    expect((await jobsOf(d)).map((j) => j.payload)).toEqual([
      { channel: "email", message_type: "requested_document", template_id: tpl.rows[0].id, document_id: d, contact_id: c, reply_to_user_id: issuer.id },
    ]);
    expect(r.paused).toBe(false);
    // a second send uses the same template; nothing more is seeded
    await send(manager, d);
    expect((await asAdmin((q) => one<{ n: number }>(q, "select count(*)::int as n from public.message_templates where organization_id = $1 and notice_kind = 'document_link' and channel = 'email'", [org]))).n).toBe(1);
    // the list: two emails, waiting, no address
    const list = await queue(owner, d);
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ state: "waiting", automatic: false });
    expect(JSON.stringify(list)).not.toContain("dana@");
    for (const u of [member, viewer]) expect(await queue(u, d), u.email).toEqual([]);
  });

  it("refused: no email, a cancelled document, an unreadable one, another business, a viewer, a member without the rights, the key off", async () => {
    const noMail = await doc(await contact(null));
    expect((await pgError(send(owner, noMail))).hint).toBe("record_email:no_address");
    const c = await contact("x@example.test");
    const cancelled = await doc(c);
    await asUser(owner.id, (q) => q("update public.accounting_documents set status = 'cancelled', cancel_reason = 'טעות' where id = $1", [cancelled]));
    expect((await pgError(send(owner, cancelled))).hint).toBe("document_link:cancelled");
    const d = await doc(c);
    for (const u of [viewer, member]) expect((await pgError(send(u, d))).code, u.email).toBe("42501");
    expect((await pgError(send(outsider, d))).code).toBe("42501");
    expect((await pgError(send(outsider, d, otherOrg))).code).toBe("42501");
    // a document of a contact the issuer does not read (the contact's own visibility; owned by someone else on a private org)
    await asAdmin((q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    try {
      const hidden = await doc(await contact("h@example.test"));
      expect((await pgError(send(issuer, hidden))).code).toBe("42501");
    } finally {
      await asAdmin((q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
    }
    await setFeatures(org, { ...FEATURES, documents: false });
    try {
      expect((await pgError(send(owner, d))).hint).toBe("feature:documents");
    } finally {
      await setFeatures(org, FEATURES);
    }
    expect(await jobsOf(d)).toEqual([]);
  });

  it("the composer fills the fields, mints the link last and the earlier WhatsApp link keeps working; a changed state is refused", async () => {
    const c = await contact("dana2@example.test");
    const d = await doc(c);
    // a person sent a link by WhatsApp first
    const whatsapp = await asUser(owner.id, async (q) => (await one<{ t: string }>(q, "select public.document_link_create($1, $2) as t", [org, d])).t);
    const r = await send(owner, d);
    const answer = await compose(await prepared(r.job_id));
    expect(answer.refused).toBeUndefined();
    expect(answer.to).toBe("dana2@example.test");
    const links = answer.links as string[];
    expect(links).toHaveLength(1);
    expect(links[0].startsWith(`${SITE}/f/doc/`)).toBe(true);
    const token = links[0].slice(`${SITE}/f/doc/`.length);
    expect(answer.text).toContain(links[0]);
    expect(answer.text).toContain("חשבונית מס DM-");
    expect(answer.subject).toContain("חשבונית מס DM-");
    // both links open the document; the email's is a 'message' link of this job
    expect((await page(whatsapp)).document).toBeTruthy();
    expect((await page(token)).document).toBeTruthy();
    const kinds = await asAdmin(async (q) =>
      (await q<{ made_by: string; job_id: string | null; token_hash: string }>("select made_by, job_id, token_hash from app.document_link_tokens where document_id = $1 order by seq", [d])).rows,
    );
    expect(kinds).toEqual([
      { made_by: "screen", job_id: null, token_hash: sha256(whatsapp) },
      { made_by: "message", job_id: r.job_id, token_hash: sha256(token) },
    ]);

    // the document cancelled after queueing: refused, nothing minted
    const r2 = await send(owner, d);
    await asUser(owner.id, (q) => q("update public.accounting_documents set status = 'cancelled', cancel_reason = 'טעות' where id = $1", [d]));
    expect((await compose(await prepared(r2.job_id))).refused).toBe("document_changed");
    expect((await asAdmin((q) => one<{ n: number }>(q, "select count(*)::int as n from app.document_link_tokens where document_id = $1", [d]))).n).toBe(2);

    // a document on a deal goes to the deal's contact; the deal's contact changed after queueing = refused
    const c3 = await contact("dana3@example.test");
    const c4 = await contact("dana4@example.test");
    const deal = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id) values ($1, 'עסקה', $2, $3, $4) returning id", [org, pipe.pipelineId, pipe.stageId, c3])).id,
    );
    const d3 = await doc(null, { deal });
    const r3 = await send(owner, d3);
    expect((await jobsOf(d3))[0].payload.contact_id).toBe(c3);
    await asUser(owner.id, (q) => q("update public.deals set contact_id = $2 where id = $1", [deal, c4]));
    expect((await compose(await prepared(r3.job_id))).refused).toBe("customer_changed");
  });

  it("revoke ends every live link; a privacy erasure's trigger turns every link off", async () => {
    const c = await contact("dana4@example.test");
    const d = await doc(c);
    const first = await asUser(owner.id, async (q) => (await one<{ t: string }>(q, "select public.document_link_create($1, $2) as t", [org, d])).t);
    const r = await send(owner, d);
    const answer = await compose(await prepared(r.job_id));
    const token = (answer.links as string[])[0].slice(`${SITE}/f/doc/`.length);
    expect(await asUser(owner.id, async (q) => (await one<{ r: boolean }>(q, "select public.document_link_revoke($1, $2) as r", [org, d])).r)).toBe(true);
    await notFound(first);
    await notFound(token);

    const d2 = await doc(c);
    const a = await asUser(owner.id, async (q) => (await one<{ t: string }>(q, "select public.document_link_create($1, $2) as t", [org, d2])).t);
    const b = await asUser(owner.id, async (q) => (await one<{ t: string }>(q, "select public.document_link_create($1, $2) as t", [org, d2])).t);
    // the erasure marks the document's audit entries erased; the trigger ends every link
    await asAdmin((q) => q("update public.audit_log set changes = '{\"erased\": true}'::jsonb where entity_type = 'accounting_documents' and entity_id = $1", [d2]));
    await notFound(a);
    await notFound(b);
    expect((await asAdmin((q) => one<{ n: number }>(q, "select count(*)::int as n from app.document_link_tokens where document_id = $1 and revoked_at is null", [d2]))).n).toBe(0);
  });

  it("at most 10 live links, a link per send: the 11th cancels the oldest, whoever made it, never the link just issued", async () => {
    // owner (456) א
    const issue = (d: string, madeBy: "message" | "screen") =>
      asAdmin(async (q) => (await one<{ t: string }>(q, "select app.document_link_token_issue($1, $2, $3, $4, null) as t", [org, d, owner.id, madeBy])).t);
    const d = await doc(await contact("ten@example.test"));
    const whatsapp = await asUser(owner.id, async (q) => (await one<{ t: string }>(q, "select public.document_link_create($1, $2) as t", [org, d])).t);
    const messages: string[] = [];
    for (let i = 0; i < 9; i++) messages.push(await issue(d, "message"));
    // ten live: all work
    expect((await page(whatsapp)).document).toBeTruthy();
    // the 11th (an email's) cancels the oldest, here the WhatsApp link
    const eleventh = await issue(d, "message");
    await notFound(whatsapp);
    expect((await page(eleventh)).document).toBeTruthy();
    for (const t of messages) expect((await page(t)).document).toBeTruthy();
    // the next one (a screen link) cancels the oldest message link
    const screen = await issue(d, "screen");
    await notFound(messages[0]);
    expect((await page(screen)).document).toBeTruthy();
    expect((await asAdmin((q) => one<{ n: number }>(q, "select count(*)::int as n from app.document_link_tokens where document_id = $1 and revoked_at is null", [d]))).n).toBe(10);
  });

  it("the automatic email: once per recorded provider document, decided by the issue request's stored choice", async () => {
    await delivery("system");
    const c = await contact("auto@example.test");
    const d = await providerDoc(c);
    const jobs = await jobsOf(d);
    expect(jobs).toHaveLength(1);
    expect(Object.keys(jobs[0].payload).sort()).toEqual(["channel", "contact_id", "document_id", "message_type", "template_id"]);
    const answer = await compose(await prepared(jobs[0].id));
    expect(answer.refused).toBeUndefined();
    expect(answer.reply_to).toBeNull();
    // once: a later update of the document queues nothing more
    await asAdmin((q) => q("update public.accounting_documents set allocation_number = '123456789' where id = $1", [d])).catch(() => null);
    expect(await jobsOf(d)).toHaveLength(1);
    expect(await outcomeOf(d)).toBe("queued");
    // a document a person recorded (no provider) is never sent automatically
    expect(await jobsOf(await doc(c))).toEqual([]);
    // a document inserted with provider ids by anything but invoice_issue_record (a future documents.pull / import) is not sent
    const pulled = await asAdmin(async (q) =>
      (
        await one<{ id: string }>(
          q,
          `insert into public.accounting_documents (organization_id, contact_id, doc_type, number, doc_date, amount_agorot, provider, provider_document_id)
           values ($1, $2, 'tax_invoice_receipt', $3, current_date, 11700, 'fake', $4) returning id`,
          [org, c, `DP-${++n}`, `fake_${randomUUID()}`],
        )
      ).id,
    );
    expect(await jobsOf(pulled)).toEqual([]);
    expect(await outcomeOf(pulled)).toBeNull();
  });

  it("provider then switch: a request opened for the provider is never emailed by us, whatever the setting is when recorded", async () => {
    const c = await contact("prov-first@example.test");
    await delivery("provider");
    const request = await openRequest(c, basePayload({ send_email: true, delivery: "provider" }));
    await delivery("system");
    const d = await recordRequest(request);
    expect(await jobsOf(d)).toEqual([]);
    expect(await outcomeOf(d)).toBeNull();
    // owner (453) ב: opened under 'provider' with send_email false (the provider had no address): ours goes, by the contact's
    // email, else SMS; a credit (the provider's credit call carries no email request) goes by ours too
    const d2 = await providerDoc(c, basePayload({ send_email: false, delivery: "provider" }), issuer);
    expect((await jobsOf(d2)).map((j) => j.payload.channel)).toEqual(["email"]);
    const credit = await providerDoc(c, basePayload({ doc_type: "credit_invoice", send_email: false, delivery: "provider" }), issuer);
    expect((await jobsOf(credit)).map((j) => j.payload.channel)).toEqual(["email"]);
    // neither email nor phone under 'provider': nothing is sent, the document reads "לא נשלח ללקוח", and the notice sends the
    // person to the provider's site (the card's email from the system is refused under 'provider')
    await delivery("provider");
    try {
      const since = await now();
      const none = await providerDoc(await contact(null), basePayload({ send_email: false, delivery: "provider" }), issuer);
      expect(await jobsOf(none)).toEqual([]);
      expect(await outcomeOf(none)).toBe("no_address");
      const told = await noticesTo(since);
      expect(told.map((t) => t.user_id)).toEqual([issuer.id]);
      expect(told[0].body).toContain("כי לנמען אין אימייל ואין טלפון");
      expect(told[0].body).toContain("הוסיפו ללקוח אימייל ושלחו אותו מאתר ספק החשבוניות.");
      expect(told[0].body).not.toContain("מכרטיס המסמכים");
      const outcomes = await asUser(owner.id, async (q) => (await one<{ r: Record<string, { outcome: string }> }>(q, "select public.document_send_outcomes($1, $2) as r", [org, [none, d2]])).r);
      expect(outcomes[none]).toEqual({ outcome: "no_address", channel: null });
      expect(outcomes[d2]).toEqual({ outcome: "queued", channel: "email" });
    } finally {
      await delivery("system");
    }
  });

  it("by SMS when the customer has no email (owner (453) ב): the balance, the marked SMS template, the link minted last", async () => {
    await delivery("system");
    const phoned = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, last_name, phone, owner_id) values ($1, 'רוני', 'לוי', '052-7654321', $2) returning id", [org, owner.id])).id,
    );
    // no SMS room (the sms key off, or no loaded balance): not queued, outcome no_sms, the requester told
    await setFeatures(org, { ...FEATURES, sms: false });
    const since = await now();
    const waiting = await providerDoc(phoned, basePayload(), issuer);
    expect(await jobsOf(waiting)).toEqual([]);
    expect(await outcomeOf(waiting)).toBe("no_sms");
    // review item C: the notice says why: SMS is not in the plan
    expect((await noticesTo(since))[0].body).toContain("שליחת SMS אינה כלולה בחבילה של העסק");
    // the issue page's plan says so too (review item B): no SMS promised without room
    const plan = (kind: string, id: string) =>
      asUser(owner.id, async (q) => (await one<{ p: { channel: string | null; sends: boolean } }>(q, "select public.document_delivery_plan($1, $2, $3) as p", [org, kind, id])).p);
    expect(await plan("contact", phoned)).toMatchObject({ channel: "no_sms", sends: false });
    await setFeatures(org, { ...FEATURES, sms: true });
    try {
      // the sms key but no loaded balance: the notice says there is no balance
      const since2 = await now();
      const noBalance = await providerDoc(phoned, basePayload(), issuer);
      expect(await outcomeOf(noBalance)).toBe("no_sms");
      expect((await noticesTo(since2))[0].body).toContain("ואין לעסק יתרת SMS");
      // with a loaded balance: an SMS job of the service type, from the marked SMS template
      await asAdmin((q) => q("select app.sms_balance_move($1, 'grant', 5000, null, 5000, null, null)", [org]));
      expect(await plan("contact", phoned)).toMatchObject({ channel: "sms", sends: true });
      const d = await providerDoc(phoned, basePayload(), issuer);
      const [job] = await jobsOf(d);
      expect(job.payload).toMatchObject({ channel: "sms", message_type: "requested_document", document_id: d, contact_id: phoned });
      const tpl = await asAdmin(async (q) =>
        (await one<{ notice_kind: string; channel: string; wording_version: string }>(q, "select notice_kind, channel, wording_version from public.message_templates where id = $1", [job.payload.template_id])),
      );
      expect(tpl).toEqual({ notice_kind: "document_link", channel: "sms", wording_version: "document-link-sms-draft-1" });
      const claimed = await prepared(job.id);
      const answer = await asService(async (q) => (await one<{ r: Answer }>(q, "select public.sms_job_compose($1, $2, $3) as r", [claimed.id, claimed.lease, SITE])).r);
      expect(answer.refused).toBeUndefined();
      expect(answer.to).toBe("+972527654321");
      expect(answer.text).toContain("חשבונית מס/קבלה DP-");
      expect(String(answer.text)).toContain(`${SITE}/f/doc/`);
      const token = String(answer.text).split(`${SITE}/f/doc/`)[1].slice(0, 64);
      expect((await page(token)).document).toBeTruthy();
      const kinds = await asAdmin(async (q) => (await q<{ made_by: string; job_id: string }>("select made_by, job_id from app.document_link_tokens where document_id = $1", [d])).rows);
      expect(kinds).toEqual([{ made_by: "message", job_id: job.id }]);
      expect(await outcomeOf(d)).toBe("queued");
      // the SMS template is kept like the email one
      expect((await pgError(asUser(owner.id, (q) => q("delete from public.message_templates where id = $1", [job.payload.template_id])))).hint).toBe("message_template:document_link_delete");
    } finally {
      await setFeatures(org, FEATURES);
    }
  });

  it("a queued automatic message that ends unsent marks the document and tells once; the card's list shows the channel", async () => {
    await delivery("system");
    const c = await contact("ends@example.test");
    const since = await now();
    const d = await providerDoc(c, basePayload(), issuer);
    const [job] = await jobsOf(d);
    expect(await outcomeOf(d)).toBe("queued");
    // the queue refused it (an SMS that waited past 24 hours for balance reads the same way)
    await asAdmin((q) => q("update app.jobs set status = 'refused', last_error = 'refused:sms_balance_expired' where id = $1", [job.id]));
    expect(await asAdmin(async (q) => (await one<{ n: number }>(q, "select app.document_message_ends() as n")).n)).toBeGreaterThanOrEqual(1);
    expect(await asAdmin(async (q) => (await one<{ o: string; c: string }>(q, "select outcome as o, end_code as c from app.document_messages where document_id = $1", [d])))).toEqual({ o: "not_sent", c: "sms_balance" });
    // once: a second run tells no one again
    await asAdmin((q) => q("select app.document_message_ends()"));
    const told = await noticesTo(since);
    expect(told.map((t) => t.user_id)).toEqual([issuer.id]);
    expect(told[0].body).toContain("יתרת ה-SMS של העסק נגמרה");
    // the mark and the card's list
    const outcomes = await asUser(owner.id, async (q) => (await one<{ r: Record<string, { outcome: string }> }>(q, "select public.document_send_outcomes($1, $2) as r", [org, [d]])).r);
    expect(outcomes[d]).toEqual({ outcome: "not_sent", channel: "email" });
    const list = await queue(owner, d);
    expect(list[0]).toMatchObject({ channel: "email", state: "not_sent", reason: "sms_balance" });
    // a composer's consent refusal (dead job) reads consent
    const d2 = await providerDoc(c, basePayload(), issuer);
    const [job2] = await jobsOf(d2);
    await asAdmin((q) => q("update app.jobs set status = 'dead', provider_error_code = 'consent_blocked' where id = $1", [job2.id]));
    await asAdmin((q) => q("select app.document_message_ends()"));
    expect(await asAdmin(async (q) => (await one<{ c: string }>(q, "select end_code as c from app.document_messages where document_id = $1", [d2])).c)).toBe("consent");
    // the consent notice never sends the person to the card (a card send to a blocked address is refused too)
    const consentNotice = await asAdmin(async (q) =>
      (await q<{ body: string }>("select body from public.notifications where organization_id = $1 and title = $2 and body like '%ביקש לא לקבל%' order by created_at desc limit 1", [org, NOTICE_TITLE])).rows[0].body,
    );
    expect(consentNotice).toContain("הכתובת חסומה לשליחה. אפשר לשלוח ללקוח בדרך אחרת.");
    expect(consentNotice).not.toContain("מכרטיס המסמכים");
    // a consent that could not be judged (fail closed) is 'other', not consent
    const d3 = await providerDoc(c, basePayload(), issuer);
    const [job3] = await jobsOf(d3);
    await asAdmin((q) => q("update app.jobs set status = 'refused', last_error = 'refused:consent_unknown' where id = $1", [job3.id]));
    await asAdmin((q) => q("select app.document_message_ends()"));
    expect(await asAdmin(async (q) => (await one<{ c: string }>(q, "select end_code as c from app.document_messages where document_id = $1", [d3])).c)).toBe("other");
  });

  it("the sweep takes sent jobs out of the queue, takes an 8-day-old row once, and keeps the outcome when the notice fails", async () => {
    await delivery("system");
    const c = await contact("sweep@example.test");
    // a sent job: outcome sent, never marked "לא נשלח ללקוח"
    const sent = await providerDoc(c, basePayload(), issuer);
    const [sentJob] = await jobsOf(sent);
    await asAdmin((q) => q("update app.jobs set status = 'done' where id = $1", [sentJob.id]));
    await asAdmin((q) => q("select app.document_message_ends()"));
    expect(await outcomeOf(sent)).toBe("sent");
    const outcomes = await asUser(owner.id, async (q) => (await one<{ r: Record<string, { outcome: string }> }>(q, "select public.document_send_outcomes($1, $2) as r", [org, [sent]])).r);
    expect(outcomes[sent].outcome).toBe("sent");
    // a row 8 days old whose job never ended: taken once as not_sent/other
    const old = await providerDoc(c, basePayload(), issuer);
    const [oldJob] = await jobsOf(old);
    await asAdmin((q) => q("update app.jobs set status = 'queued' where id = $1", [oldJob.id]));
    await asAdmin((q) => q("update app.document_messages set created_at = now() - interval '9 days' where document_id = $1", [old]));
    await asAdmin((q) => q("select app.document_message_ends()"));
    expect(await asAdmin(async (q) => (await one<{ o: string; c: string }>(q, "select outcome as o, end_code as c from app.document_messages where document_id = $1", [old])))).toEqual({ o: "not_sent", c: "other" });
    // a younger row whose job still waits stays queued
    const young = await providerDoc(c, basePayload(), issuer);
    await asAdmin((q) => q("select app.document_message_ends()"));
    expect(await outcomeOf(young)).toBe("queued");
    // a notice that raises (inside a rolled-back savepoint): the outcome is kept all the same
    const failing = await providerDoc(c, basePayload(), issuer);
    const [failJob] = await jobsOf(failing);
    const kept = await asAdmin(async (q) => {
      await q("savepoint review_notice");
      try {
        await q("create or replace function app.document_message_notice(p_doc public.accounting_documents, p_req app.invoice_issue_requests, p_outcome text) returns void language plpgsql as $f$ begin raise exception 'boom'; end $f$");
        await q("update app.jobs set status = 'dead' where id = $1", [failJob.id]);
        await q("select app.document_message_ends()");
        return (await one<{ o: string }>(q, "select outcome as o from app.document_messages where document_id = $1", [failing])).o;
      } finally {
        await q("rollback to savepoint review_notice");
      }
    });
    expect(kept).toBe("not_sent");
  });

  it("a template that already holds the seeded name: the seed takes a free variant (review item E)", async () => {
    const owner4 = await createUser("dmsg-owner4");
    const org4 = await createOrg(owner4.id, "עסק עם שם תפוס");
    await setFeatures(org4, FEATURES);
    await asAdmin((q) => q("insert into public.message_templates (organization_id, name, channel, message_type, body) values ($1, 'מסמך ללקוח (אימייל)', 'sms', 'marketing', 'שלום')", [org4]));
    const c4 = await contact("name@example.test", org4, owner4);
    const d4 = await doc(c4, { orgId: org4, u: owner4 });
    await send(owner4, d4, org4);
    const names = await asAdmin(async (q) =>
      (await q<{ name: string }>("select name from public.message_templates where organization_id = $1 and notice_kind = 'document_link' order by channel", [org4])).rows.map((r) => r.name),
    );
    expect(names).toEqual(["מסמך ללקוח (אימייל) (2)", "מסמך ללקוח (SMS)"]);
  });

  it("a full template list (50) is told with what to do (owner (457) א)", async () => {
    const owner3 = await createUser("dmsg-owner3");
    const org3 = await createOrg(owner3.id, "עסק מלא");
    await setFeatures(org3, FEATURES);
    await asAdmin(async (q) => {
      const { n } = await one<{ n: number }>(q, "select count(*)::int as n from public.message_templates where organization_id = $1", [org3]);
      for (let i = n; i < 50; i++) {
        await q("insert into public.message_templates (organization_id, name, channel, message_type, body) values ($1, $2, 'sms', 'marketing', 'שלום')", [org3, `מילוי ${i}`]);
      }
    });
    const c3 = await contact("full@example.test", org3, owner3);
    const d3 = await doc(c3, { orgId: org3, u: owner3 });
    expect((await pgError(send(owner3, d3, org3))).hint).toBe("document_message:templates_full");
    const since = await now();
    const auto = await recordRequest(await openRequest(c3, basePayload(), owner3, org3));
    expect(await asAdmin(async (q) => (await one<{ o: string }>(q, "select outcome as o from app.document_messages where document_id = $1", [auto])).o)).toBe("no_template");
    const told = await asAdmin(async (q) =>
      (await q<{ body: string }>("select body from public.notifications where organization_id = $1 and title = $2 and created_at >= $3", [org3, NOTICE_TITLE, since])).rows,
    );
    expect(told).toHaveLength(1);
    expect(told[0].body).toContain("רשימת התבניות מלאה (50). מחקו תבנית שלא בשימוש כדי שמסמכים יישלחו ללקוחות אוטומטית.");
  });

  it("system then switch: a request opened under 'system' is emailed by us, and the waiting job is not refused by a later switch", async () => {
    const c = await contact("sys-first@example.test");
    await delivery("system");
    const request = await openRequest(c, basePayload());
    await delivery("provider");
    try {
      const d = await recordRequest(request);
      const [job] = await jobsOf(d);
      expect(job).toBeDefined();
      const answer = await compose(await prepared(job.id));
      expect(answer.refused).toBeUndefined();
      expect(answer.to).toBe("sys-first@example.test");
    } finally {
      await delivery("system");
    }
    // the stored choice decides at compose time too: a request whose payload says the provider sends it is refused
    const d2 = await providerDoc(c);
    const [j2] = await jobsOf(d2);
    await asAdmin((q) => q("update app.invoice_issue_requests set payload = payload || '{\"send_email\": true}'::jsonb where document_id = $1", [d2]));
    expect((await compose(await prepared(j2.id))).refused).toBe("delivery_changed");
  });

  it("an old request (opened before the stored choice): send_email true = the provider's, false = ours; never both", async () => {
    const c = await contact("old@example.test");
    const old = (send: boolean) => {
      const p = basePayload({ send_email: send }) as Record<string, unknown>;
      delete p.delivery;
      return p;
    };
    const byProvider = await providerDoc(c, old(true));
    expect(await jobsOf(byProvider)).toEqual([]);
    const byUs = await providerDoc(c, old(false));
    expect(await jobsOf(byUs)).toHaveLength(1);
  });

  it("an automatic email not queued tells the requester once, else the owners and admins: type and number only", async () => {
    await delivery("system");
    // no email: the requester (an active member) is told
    const since = await now();
    const quiet = await providerDoc(await contact(null), basePayload(), issuer);
    expect(await jobsOf(quiet)).toEqual([]);
    expect(await outcomeOf(quiet)).toBe("no_address");
    const told = await noticesTo(since);
    expect(told.map((t) => t.user_id)).toEqual([issuer.id]);
    expect(told[0].body).toContain("חשבונית מס/קבלה DP-");
    expect(told[0].body).not.toContain("דנה");
    // the requester no longer an active member: the active owners and admins are told (the rule called on its own, since
    // invoice_issue_record records nothing for a requester who is gone)
    const gone = await addMember(org, owner.id, "member", "dmsg-gone");
    const req = await openRequest(await contact(null), basePayload(), gone);
    await asAdmin((q) => q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [org, gone.id]));
    const since2 = await now();
    await asAdmin((q) =>
      q("select app.document_message_notice(d, r, 'no_customer') from public.accounting_documents d, app.invoice_issue_requests r where d.id = $1 and r.id = $2", [quiet, req]),
    );
    const owners = (await noticesTo(since2)).map((t) => t.user_id);
    expect(owners).toEqual([owner.id]);
    // a switched-off template: no_template, told
    await asUser(owner.id, (q) => q("update public.message_templates set is_active = false where organization_id = $1 and notice_kind = 'document_link' and channel = 'email'", [org]));
    try {
      const since3 = await now();
      const off = await providerDoc(await contact("off@example.test"));
      expect(await outcomeOf(off)).toBe("no_template");
      expect((await noticesTo(since3)).map((t) => t.user_id)).toEqual([owner.id]);
    } finally {
      await asUser(owner.id, (q) => q("update public.message_templates set is_active = true where organization_id = $1 and notice_kind = 'document_link' and channel = 'email'", [org]));
    }
  });

  it("the documents email template is kept: never deleted, never another channel or type; seeded again while none exists", async () => {
    await send(owner, await doc(await contact("seed@example.test")));
    const tpl = await asAdmin(async (q) => (await one<{ id: string }>(q, "select id from public.message_templates where organization_id = $1 and notice_kind = 'document_link' and channel = 'email'", [org])).id);
    expect((await pgError(asUser(owner.id, (q) => q("delete from public.message_templates where id = $1", [tpl])))).hint).toBe("message_template:document_link_delete");
    expect((await pgError(asUser(owner.id, (q) => q("update public.message_templates set channel = 'sms', subject = null where id = $1", [tpl])))).hint).toBe("message_template:document_link_kind");
    expect((await pgError(asUser(owner.id, (q) => q("update public.message_templates set message_type = 'marketing' where id = $1", [tpl])))).hint).toBe("message_template:document_link_kind");
    // the wording, name and switch are a person's to edit
    await asUser(owner.id, (q) => q("update public.message_templates set name = 'המסמך שלכם', body = body || ' תודה.' where id = $1", [tpl]));
    // a business without one (a server path removed it) gets it seeded again on the next send
    await asAdmin((q) => q("delete from public.message_templates where id = $1", [tpl]));
    await send(owner, await doc(await contact("seed2@example.test")));
    expect((await asAdmin((q) => one<{ n: number }>(q, "select count(*)::int as n from public.message_templates where organization_id = $1 and notice_kind = 'document_link' and channel = 'email'", [org]))).n).toBe(1);
  });

  it("a person's send: refused while the provider emails the documents; the composer refuses a sender who may no longer send", async () => {
    const c = await contact("person@example.test");
    const d = await doc(c);
    await delivery("provider");
    try {
      expect((await pgError(send(owner, d))).hint).toBe("document_message:provider_delivery");
    } finally {
      await delivery("system");
    }
    const r = await send(issuer, d);
    await asUser(owner.id, (q) => q("select public.set_member_permissions($1, $2, '{}')", [org, issuer.id]));
    try {
      expect((await compose(await prepared(r.job_id))).refused).toBe("sender_gone");
    } finally {
      await asUser(owner.id, (q) => q("select public.set_member_permissions($1, $2, '{issue_documents}')", [org, issuer.id]));
    }
    const r2 = await send(manager, d);
    await asAdmin((q) => q("update public.memberships set status = 'suspended' where organization_id = $1 and user_id = $2", [org, manager.id]));
    try {
      expect((await compose(await prepared(r2.job_id))).refused).toBe("sender_gone");
    } finally {
      await asAdmin((q) => q("update public.memberships set status = 'active' where organization_id = $1 and user_id = $2", [org, manager.id]));
    }
  });

  it("refused for a session without the required second step, a support session and an HEB-08 deputy", async () => {
    const c = await contact("guard@example.test");
    const d = await doc(c);
    // a business that requires two-step verification: an aal1 session gets no role; aal2 sends
    await asAdmin((q) => q("update public.organizations set require_mfa = true where id = $1", [org]));
    try {
      expect((await pgError(send(owner, d))).code).toBe("42501");
      const r = await asMfaUser(owner.id, async (q) => (await one<{ r: { job_id: string } }>(q, "select public.document_message_send($1, $2) as r", [org, d])).r);
      expect(r.job_id).toBeTruthy();
    } finally {
      await asAdmin((q) => q("update public.organizations set require_mfa = false where id = $1", [org]));
    }
    // platform support in a customer-approved session is a viewer
    const support = await createUser("dmsg-support");
    await asAdmin((q) => q("insert into app.platform_staff (user_id, role) values ($1, 'support') on conflict (user_id) do update set role = excluded.role", [support.id]));
    await asAdmin((q) => q("insert into public.support_access_grants (organization_id, expires_at) values ($1, now() + interval '1 hour')", [org]));
    try {
      await asMfaUser(support.id, (q) => q("select public.platform_open_support($1)", [org]));
      expect((await pgError(asMfaUser(support.id, (q) => q("select public.document_message_send($1, $2)", [org, d])))).code).toBe("42501");
    } finally {
      await asAdmin((q) => q("update public.support_access_grants set revoked_at = now() where organization_id = $1", [org]));
      await asAdmin((q) => q("delete from app.platform_staff where user_id = $1", [support.id]));
    }
    // an HEB-08 deputy who reads the customer only through the deputy rule, with the documents key
    const away = await addMember(org, owner.id, "member", "dmsg-away");
    const deputy = await addMember(org, owner.id, "member", "dmsg-deputy");
    await asUser(owner.id, (q) => q("select public.set_member_permissions($1, $2, '{documents}')", [org, deputy.id]));
    const theirs = await contact("theirs@example.test", org, away);
    const dd = await doc(theirs, { u: owner });
    await asUser(owner.id, (q) => q("insert into public.tasks (organization_id, title, owner_id, contact_id) values ($1, 'לחזור ללקוח', $2, $3)", [org, away.id, theirs]));
    await asUser(owner.id, (q) =>
      q(
        `insert into public.member_leaves (organization_id, user_id, starts_on, ends_on, kind, deputy_id)
         values ($1, $2, (now() at time zone 'Asia/Jerusalem')::date - 1, (now() at time zone 'Asia/Jerusalem')::date + 2, 'vacation', $3)`,
        [org, away.id, deputy.id],
      ),
    );
    await asAdmin((q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    try {
      expect(await asUser(deputy.id, async (q) => (await q("select 1 from public.contacts where id = $1", [theirs])).rowCount)).toBe(1);
      expect((await pgError(send(deputy, dd))).code).toBe("42501");
      expect(await jobsOf(dd)).toEqual([]);
    } finally {
      await asAdmin((q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
      await asAdmin((q) =>
        q("update public.member_leaves set starts_on = '2000-01-01', ends_on = '2000-01-01', deputy_id = null where organization_id = $1 and user_id = $2", [org, away.id]),
      );
      await asUser(owner.id, (q) => q("select public.set_member_permissions($1, $2, '{}')", [org, deputy.id]));
    }
  });

  it("the provider path: send_email is judged on the address the adapter is given; the page's plan says what will happen", async () => {
    const withMail = await contact("prov@example.test");
    const noMail = await contact(null);
    const deal = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id) values ($1, 'עסקה', $2, $3, $4) returning id", [org, pipe.pipelineId, pipe.stageId, withMail])).id,
    );
    // a contact with no email of its own but a billing email: the provider is given the billing email, and emails it
    const billed = await contact(null);
    await asUser(owner.id, (q) => q("update public.contacts set billing_email = 'billing@example.test' where id = $1", [billed]));
    const plan = (u: U, kind: string, id: string) =>
      asUser(u.id, async (q) => (await one<{ p: { allowed: boolean; delivery?: string; sends?: boolean } }>(q, "select public.document_delivery_plan($1, $2, $3) as p", [org, kind, id])).p);
    await delivery("provider");
    try {
      expect(await plan(owner, "contact", withMail)).toEqual({ allowed: true, delivery: "provider", sends: true, channel: "provider" });
      expect(await plan(owner, "contact", noMail)).toEqual({ allowed: true, delivery: "provider", sends: false, channel: null });
      expect(await plan(owner, "contact", billed)).toEqual({ allowed: true, delivery: "provider", sends: true, channel: "provider" });
      // the adapter is given the billing email (the document's customer block), the address send_email was judged on
      expect(await asUser(owner.id, async (q) => (await one<{ e: string | null }>(q, "select app.invoice_customer($1::uuid, $2::uuid, null::uuid) ->> 'email' as e", [org, billed])).e)).toBe("billing@example.test");
    } finally {
      await delivery("system");
    }
    // under 'system' our email goes to the contact, else the deal's contact, never the billing email
    expect(await plan(owner, "contact", withMail)).toEqual({ allowed: true, delivery: "system", sends: true, channel: "email" });
    expect(await plan(owner, "contact", billed)).toEqual({ allowed: true, delivery: "system", sends: false, channel: null });
    expect(await plan(owner, "deal", deal)).toEqual({ allowed: true, delivery: "system", sends: true, channel: "email" });
    // only someone who may issue documents learns the answer: a viewer and a member without the right get {allowed:false}
    expect(await plan(viewer, "contact", withMail)).toEqual({ allowed: false });
    expect(await plan(member, "contact", withMail)).toEqual({ allowed: false });
    expect(await plan(issuer, "contact", withMail)).toEqual({ allowed: true, delivery: "system", sends: true, channel: "email" });
    // a person outside the business learns nothing
    expect((await pgError(plan(outsider, "contact", withMail))).code).toBeTruthy();
    // no settings row = system
    expect((await asAdmin((q) => one<{ e: boolean }>(q, "select app.document_delivery_send_email($1, 'a@example.test') as e", [otherOrg]))).e).toBe(false);
    // the openers judge the adapter's address and store the setting; a credit never asks the provider to email
    const bodies = await asAdmin(async (q) =>
      (await q<{ name: string; b: string }>("select p.proname as name, pg_get_functiondef(p.oid) as b from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app' and p.proname in ('invoice_issue_open', 'invoice_credit_open')")).rows,
    );
    expect(bodies).toHaveLength(2);
    for (const b of bodies) {
      expect(b.b).toContain("'delivery', app.document_delivery_of(p_org)");
      expect(b.b).not.toContain("provider_sends_email,");
      if (b.name === "invoice_issue_open") expect(b.b).toContain("'send_email', app.document_delivery_send_email(p_org, v_customer ->> 'email')");
      else expect(b.b).toContain("'send_email', false");
    }
  });

  it("review items B, D, E: a failed automatic send still keeps 'closed' and tells; the template keeps its link field; a person's queued email stops under 'provider'", async () => {
    // B: the trigger's block fails (a template lookup that raises, inside a rolled-back transaction)
    const c = await contact("fail@example.test");
    const request = await openRequest(c, basePayload(), issuer);
    const got = await asAdmin(async (q) => {
      await q("savepoint review_b");
      try {
        // HEB-07: the automatic send chooses through app.document_message_template_for (the old form is its wrapper)
        await q("create or replace function app.document_message_template_for(p_org uuid, p_channel text, p_contact uuid) returns uuid language plpgsql as $f$ begin raise exception 'boom'; end $f$");
        await q("select set_config('app.document_issue_request', $1, true)", [request]);
        const d = (
          await one<{ id: string }>(
            q,
            `insert into public.accounting_documents (organization_id, contact_id, doc_type, number, doc_date, amount_agorot, provider, provider_document_id, created_by)
             values ($1, $2, 'tax_invoice_receipt', $3, current_date, 11800, 'fake', $4, $5) returning id`,
            [org, c, `DP-${++n}`, `fake_${randomUUID()}`, issuer.id],
          )
        ).id;
        const o = (await q<{ o: string }>("select outcome as o from app.document_messages where document_id = $1", [d])).rows[0]?.o ?? null;
        const told = (await q<{ n: number }>("select count(*)::int as n from public.notifications where organization_id = $1 and user_id = $2 and title = $3 and body like '%העסק לא יכול%' and created_at = now()", [org, issuer.id, NOTICE_TITLE])).rows[0].n;
        return { o, told };
      } finally {
        await q("rollback to savepoint review_b");
      }
    });
    expect(got).toEqual({ o: "closed", told: 1 });

    // D: the marked template keeps {קישור למסמך}; one without it (a server path) is refused at compose time
    const d = await doc(await contact("tpl@example.test"));
    const r = await send(owner, d);
    const tpl = await asAdmin(async (q) => (await one<{ id: string }>(q, "select id from public.message_templates where organization_id = $1 and notice_kind = 'document_link' and channel = 'email'", [org])).id);
    expect((await pgError(asUser(owner.id, (q) => q("update public.message_templates set body = 'שלום {שם פרטי}' where id = $1", [tpl])))).hint).toBe("message_template:document_link_field");
    const body = await asAdmin(async (q) => (await one<{ b: string }>(q, "select body as b from public.message_templates where id = $1", [tpl])).b);
    await asAdmin((q) => q("update public.message_templates set body = 'שלום {שם פרטי}' where id = $1", [tpl]));
    try {
      expect((await compose(await prepared(r.job_id))).refused).toBe("template_changed");
    } finally {
      await asAdmin((q) => q("update public.message_templates set body = $2 where id = $1", [tpl, body]));
    }

    // E: a person's queued email is refused once the business chose the provider
    const d2 = await doc(await contact("switch@example.test"));
    const r2 = await send(owner, d2);
    await delivery("provider");
    try {
      expect((await compose(await prepared(r2.job_id))).refused).toBe("delivery_changed");
    } finally {
      await delivery("system");
    }
  });

  it("job_payload_ok takes document_id only on a requested_document to a contact, by email or (automatically) by SMS", async () => {
    const ok = (payload: Record<string, unknown>) => asAdmin(async (q) => (await one<{ r: boolean }>(q, "select app.job_payload_ok('message.send', $1) as r", [JSON.stringify(payload)])).r);
    const base = { channel: "email", message_type: "requested_document", template_id: randomUUID(), document_id: randomUUID(), contact_id: randomUUID() };
    expect(await ok(base)).toBe(true);
    expect(await ok({ ...base, reply_to_user_id: randomUUID() })).toBe(true);
    // owner (453) ב: by SMS too, but only without a person (an automatic send)
    expect(await ok({ ...base, channel: "sms" })).toBe(true);
    expect(await ok({ ...base, channel: "sms", reply_to_user_id: randomUUID() })).toBe(false);
    expect(await ok({ ...base, channel: "whatsapp" })).toBe(false);
    expect(await ok({ ...base, message_type: "marketing" })).toBe(false);
    expect(await ok({ ...base, contact_id: undefined, lead_id: randomUUID() })).toBe(false);
    expect(await ok({ ...base, quote_id: randomUUID() })).toBe(false);
    expect(await ok({ ...base, file_ids: [randomUUID()] })).toBe(false);
    expect(await ok({ ...base, document_id: "not-a-uuid" })).toBe(false);
  });

  it("the new tables and functions are closed to the API roles", async () => {
    for (const sql of ["select * from app.document_link_tokens", "select * from app.document_messages", "select * from app.document_link_template_seeds"]) {
      expect((await pgError(asService((q) => q(sql)))).code, sql).toBe("42501");
      expect((await pgError(asUser(owner.id, (q) => q(sql)))).code, sql).toBe("42501");
    }
    expect((await pgError(asService((q) => q("select public.document_message_send($1, $2)", [org, randomUUID()]))))).toBeTruthy();
    expect((await pgError(asUser(owner.id, (q) => q("select app.document_message_auto(null::public.accounting_documents)"))))).toBeTruthy();
    // a template a person writes may be saved with the document link's field, but it is never sendable (only the mark allows it)
    await asUser(owner.id, (q) =>
      q("insert into public.message_templates (organization_id, name, channel, message_type, subject, body) values ($1, 'שלי', 'email', 'requested_document', 'נושא', 'קישור: {קישור למסמך}')", [org]),
    );
    const problem = await asAdmin((q) =>
      one<{ p: string | null }>(q, "select app.message_template_sendable($1, (select id from public.message_templates where organization_id = $1 and name = 'שלי')) as p", [org]),
    );
    expect(problem.p).toBe("field_not_allowed");
  });

  it("an English customer with no active English document template is told so, and the owners through a separate call (HEB-07 review 2, (687) ב)", async () => {
    const tell = (u: U, document: string) =>
      asUser(u.id, async (q) => (await one<{ n: number }>(q, "select public.document_english_template_missing($1, $2) as n", [org, document])).n);
    const c = await contact("english@example.test");
    await asAdmin((q) => q("update public.contacts set preferred_locale = 'en' where id = $1", [c]));
    const d = await doc(c);
    await send(owner, d);
    const english = await asAdmin(async (q) =>
      (await q<{ id: string }>("select id from public.message_templates where organization_id = $1 and notice_kind = 'document_link' and channel = 'email' and locale = 'en'", [org])).rows,
    );
    expect(english.length).toBeGreaterThan(0);
    const since = await now();
    await asAdmin((q) => q("update public.message_templates set is_active = false where organization_id = $1 and notice_kind = 'document_link' and channel = 'email' and locale = 'en'", [org]));
    try {
      expect((await pgError(send(owner, d))).hint).toBe("document_message:no_english_template");
      // the person is told directly: no notice
      const told = await asAdmin(async (q) => (await q("select 1 from public.notifications where organization_id = $1 and created_at >= $2 and title = 'הודעה ללקוח לא נשלחה'", [org, since])).rows);
      expect(told).toHaveLength(0);
      // (687) ב: the action then tells the owners and admins through its own call, judged again; once a day
      expect((await pgError(tell(viewer, d))).code).toBe("42501");
      expect((await pgError(tell(outsider, d))).code).toBe("42501");
      expect(await tell(issuer, d)).toBeGreaterThan(0);
      const toldNow = await asAdmin(async (q) =>
        (await q<{ user_id: string }>("select user_id from public.notifications where organization_id = $1 and created_at >= $2 and title = 'הודעה ללקוח לא נשלחה' order by user_id", [org, since])).rows.map((r) => r.user_id),
      );
      expect(toldNow).toContain(owner.id);
      expect(toldNow).not.toContain(member.id);
      expect(await tell(owner, d)).toBe(0);
      // nothing to tell for a Hebrew customer's document
      expect(await tell(owner, await doc(await contact("he2@example.test")))).toBe(0);
      // review N4: the Hebrew template switched off too, still the English answer (and the tell judges it the same)
      await asAdmin((q) => q("update public.message_templates set is_active = false where organization_id = $1 and notice_kind = 'document_link' and channel = 'email' and locale is distinct from 'en'", [org]));
      try {
        expect((await pgError(send(owner, d))).hint).toBe("document_message:no_english_template");
        await asAdmin((q) => q("delete from app.message_refusal_notices where organization_id = $1 and reason = 'english_missing:document_link'", [org]));
        expect(await tell(owner, d)).toBeGreaterThan(0);
      } finally {
        await asAdmin((q) => q("update public.message_templates set is_active = true where organization_id = $1 and notice_kind = 'document_link' and channel = 'email' and locale is distinct from 'en'", [org]));
      }
      // review L2: a full list (50) tells the person the list is full, not to add an English template
      await asAdmin((q) =>
        q("insert into public.message_templates (organization_id, name, channel, message_type, subject, body) select $1, 'מילוי ' || g, 'email', 'marketing', 'נ', 'ט' from generate_series(1, greatest(0, 50 - (select count(*)::int from public.message_templates where organization_id = $1))) g", [org]),
      );
      try {
        // the English template exists, only switched off: switching it on is the fix, so the English answer stays
        expect((await pgError(send(owner, d))).hint).toBe("document_message:no_english_template");
        // with no English template at all a full list answers templates_full (none could be added)
        await asAdmin((q) => q("update public.message_templates set notice_kind = null, locale = 'he' where id = any($1::uuid[])", [english.map((r) => r.id)]));
        expect((await pgError(send(owner, d))).hint).toBe("document_message:templates_full");
      } finally {
        await asAdmin((q) => q("delete from public.message_templates where organization_id = $1 and name like 'מילוי %'", [org]));
        await asAdmin((q) => q("update public.message_templates set notice_kind = 'document_link', locale = 'en' where id = any($1::uuid[])", [english.map((r) => r.id)]));
      }
      // a Hebrew customer still gets the Hebrew template
      await send(owner, await doc(await contact("hebrew@example.test")));
    } finally {
      await asAdmin((q) => q("update public.message_templates set is_active = true where organization_id = $1 and notice_kind = 'document_link' and channel = 'email' and locale = 'en'", [org]));
    }
  });
});

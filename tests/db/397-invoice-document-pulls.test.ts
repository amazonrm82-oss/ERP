import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import REF_KINDS from "../unit/fixtures/request-ref-kinds.json";

import { addMember, asAdmin, asService, asUser, closePool, count, createOrg, createUser, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

// DOC-11 / DOC-12 (owner (270) (2) א, behind the fake provider; migration invoice_document_pulls): documents issued directly at
// the invoice provider are pulled a page at a time by the OPS-04 worker, matched to one contact or kept "to assign", and the
// first connection's history is imported once.

// The worker's path and the person's functions, pinned by md5(pg_get_functiondef) without carriage returns: a change needs a
// fresh independent review (answer (55)).
const REVIEWED_MD5: Record<string, string> = {
  // review items 2-8 (lane worker round 3)
  "app.invoice_document_pull_pause": "8f0d59f2aaa6d89f3eee53bb76a81dc0",
  "app.invoice_document_invalid_log": "d8b9511856bd877193bdd17889424e8b",
  "app.invoice_inbox_clear_details": "c942c5bca9ac07495d2fe91fea415a3e",
  "app.leads_invoice_inbox_clear": "0ae661d4d8342a426e0d7a3f1d82ec4f",
  "app.companies_invoice_inbox_clear": "097b4af2fa4d25b7856628dfd4a2f1e5",
  // review item 1, owner (472) ג: 021105's body; an imported document is judged with no due date and answers no balance
  "app.document_pay_rows": "269f3240415929f86cf1ed1ac662f52b",
  // review item 1, owner (472) ג: 021154's body; an imported line is listed, marked, and moves no figure
  // 21 December 2026 (RVW-191 follow-up, 021586): only `set jit = off` added, body unchanged (rechecked)
  "public.customer_ledger": "8e21bfa5425bbd81fbb576ffca5ccbca",
  // review item 1, owner (472) ג: 021154's body; an imported row is listed, marked, out of the totals (test 275 pins statement_public)
  "public.statement_staff_view": "dd4b7995517cfb75de76f003af2eadcd",
  "app.contacts_invoice_inbox_clear": "028476e35b254a0d83d3b81d9a3fc529",
  // owner (472) ג: 021109's body plus `d.imported_at is null` only
  "app.customer_open_documents": "288c0310b831a47a2d6a544e35c53a8d",
  // owner (472) ג: 021096's body; balance 0 while `imported_at` is set
  "app.debt_document_sync": "c02492d4cdad53d017132f317929f630",
  // owner (472) ג: 021281's body plus `d.imported_at is null` only; review of (927) (_customer_price_stamp_backfill.sql): the quotes part
  // counts an unanswered quote with alternatives at its base plus its cheapest alternative, rechecked: nothing else changed
  "app.digest_counts": "4c50c742c6bb267da3b1b721a6588c6d",
  "app.invoice_document_inbox_remind": "54a3e8ddefb2055479bdecb5dbdeebd0",
  "app.invoice_document_insert": "879471dff0f5d372896176b4050ced84",
  "app.invoice_document_lock": "4c8e1672baf4a86c63f6af2c5833dc2f",
  "app.invoice_document_match": "4419d86ece0cdf05a74134436f7eec7e",
  "app.invoice_document_pull_fail": "7a08bcf21e99453dbc40145d18b2b8c2",
  "app.invoice_document_pull_refusal": "8b57949c056bda71a7853177391584b3",
  "app.invoice_document_pulls_sweep": "427a3313cbe31c4c0d31fbfd043114a4",
  "app.invoice_document_shape": "3af5c3697c0a8f10bfb27958197281d6",
  // owner (477), _invoice_pull_short_ref.sql: 021355's body plus the short request ref (was a4198366f97df381af5fa0166244cdc9)
  // owner (477) ג, _invoice_lookup_by_match.sql (was 1a6971631bba9428fc4d2f811ea30169): 021376's body plus one step before the
  // number check: a document app.invoice_document_awaited names (an unrecorded live request of the same customer, day, type
  // and a total within 100 agorot; delta review H-1: any customer unless it proves another; the same day) answers 'issued_here'.
  // Nothing else changed (the comment above the step changed with it).
  "app.invoice_document_take": "13a90ddb381285a1f7b0df941ab4c8f4",
  // review H1 (total within 100 agorot), M4 (only a request whose job was claimed at least once), delta review H-1 (a) (the
  // customer unless its accountingKey proves another customer of the business); re-review: the request's own day only
  "app.invoice_document_awaited": "05a16689c47de883c11a10821ce7dc50",
  "app.invoice_ref_customer_exists": "58ea9ee37ceb8a87e92ae70ee9fe9610",
  "app.invoice_inbox_phone": "d0d69d0a6f34cf0075561864d7752b06",
  "app.invoice_inbox_reader": "99de40d9023ae32f36c220d23e4e78a4",
  // 021345's list plus documents.pull and documents.import
  // LND-13 sender (_landing_waitlist_sender.sql, owner (491) א, was 9c9ed264…): waitlist.send added, every other kind unchanged
  // BIL-09 (_billing_notice_emails.sql, owner (511) א, was f15b0894…): billing.notice added, every other kind unchanged
  // FLD-12 (_computed_stored_values.sql, owner (540) ב, (542) ב, was 72c60811…): computed.refresh and computed.number added, every other kind unchanged
  // API-04 (_outgoing_webhooks.sql, owner (636) א, was 3a73051f…): webhook.deliver added, every other kind unchanged
  // AUT-14 (_ai_automation_step.sql, owner (707) א, was d31b0e3d…): ai.step added, every other kind unchanged
  // WA-05 (_whatsapp_media.sql, owner (769) א, was f5a335f2…): whatsapp.media added, every other kind unchanged
  // SUB-06..08 (_recurring_auto_charge.sql, owner (780) א, was be94a639… of _ad_platforms.sql): 021522's body plus recurring.charge;
  // rechecked after the merge with main: every other kind unchanged
  // owner (783) א (_email_reply_to_ours.sql, was acbbbf23…): email.forward added, every other kind unchanged
  // CHN-03 (_accountant_access.sql, owner (829) ב, was 00b78123…): accountant.invite added, every other kind unchanged
  // USR-02, owner (823) ב (_notification_emails.sql, was 9dffbd2d…): notify.email added, every other kind unchanged
  // GAP-07, owner (825) א (_external_calendars.sql, was 4be65e37…): calendar.pull added, every other kind unchanged
  "app.job_kinds": "f8942aa026a6e0952fcdba4415dc1a45",
  // 021345's body plus one branch: exactly {pull_id} for the two kinds
  // LND-13 sender (_landing_waitlist_sender.sql, owner (491) א, was 014c6e2d…): 021354's body plus one branch, exactly {waitlist_id}
  // BIL-09 (_billing_notice_emails.sql, owner (511) א, was 42245913…): 021367's body plus one branch, exactly {request_id, user_id, kind}
  // FLD-12 (_computed_stored_values.sql, owner (540) ב, (542) ב, was d4045117…): 021384's body plus two branches, exactly {object_type} and {numbering_id}
  // API-04 (_outgoing_webhooks.sql, owner (636) א, was 25a93f58…): 021410's body plus one branch, exactly {delivery_id}
  // AUT-14 (_ai_automation_step.sql, owner (707) א, was 6360726c…): 021456's body plus one branch, exactly {automation_id, run_id, step_key, entity_type, record_id}
  // WA-03 outbound / WA-04 (_whatsapp_outbound.sql): deal_id and sent_by_user_id also on a WhatsApp message.send; rechecked
  // WA-05 (_whatsapp_media.sql, owner (769) א, was a773802e…): 021498's body plus one branch, exactly {media_row_id}
  // SUB-06..08 (_recurring_auto_charge.sql, owner (780) א, was e88c1dc8… of _ad_platforms.sql): 021522's body plus one branch,
  // exactly {charge_id} or exactly {setup_id} for recurring.charge; rechecked after the merge with main: the ads branches kept
  // SUB-08, owner (789) ב (_recurring_card_update_notice.sql, was 658bb660…): 021526's body plus the optional
  // recurring_charge_id key (collection only, to a contact, email or SMS, no other subject); rechecked by a diff of the bodies
  // owner (783) א (_email_reply_to_ours.sql, was 3fa5e17c…): 021531's body plus one branch, exactly {message_id, user_id}
  // for email.forward; rechecked by a diff of the bodies
  // owners (806) א, (807) ב (_email_forward_answers.sql, was 4120a62f…): 021548's body, the email.forward branch also takes
  // exactly {forward_id, user_id} (one of the two ids, never both); rechecked by a diff of the bodies
  // CHN-03 (_accountant_access.sql, owner (829) ב, was 6c514791…): 021559's body plus the accountant.invite branch, exactly {access_id, requested_by}
  // USR-02, owner (823) ב (_notification_emails.sql, was 952548c6…): 021616's body plus one branch, exactly
  // {notification_id, user_id} for notify.email; rechecked by a diff of the bodies
  // GAP-07, owner (825) א (_external_calendars.sql, was 8dc0387e…): 021622's body plus one branch, exactly {calendar_id}
  // for calendar.pull; rechecked by a diff of the bodies
  // (821) א (_whatsapp_automatic.sql, was dc67dec6…): 021630's body; collection_document_id and automation_id also on channel
  // whatsapp (two channel lists only); rechecked by a diff of the bodies
  // CAP-07 double opt-in (_double_opt_in.sql, was 8cff12ec…): 021637's body plus the optional consent_confirmation_id (type consent_confirm only and always with it, owner (888) ב,
  // email or SMS, no other subject or person); rechecked by a diff of the bodies
  // CMP-02 (_campaign_sending.sql, was e98fe30e…): 021642's body plus the optional campaign_id and campaign_recipient_id (both or
  // neither, marketing only, no person, rule, file, deal, event time or other subject); rechecked by a diff of the bodies
  // CAL-16 owner (960) ב (_booking_deposit_cancel.sql, was 66cfa8bc…): 021697's body plus the optional booking_deposit_id (type
  // booking_deposit only and always with it, email or SMS, no other subject or person); rechecked by a diff of the bodies
  // RET-03 follow-up owner (977) א (_nps_survey_page.sql, was 1fbc7eb8…): 021776's body plus the optional nps_request_id (type nps_survey only and always with it, a contact, email or SMS, no other subject or person); rechecked by a diff of the bodies
  // CMP-04 (_message_sequences.sql, was e6e145ce…): 021781's body plus sequence_id, sequence_enrollment_id and sequence_step (all
  // or none, marketing only, never with a campaign's ids or another subject, booking_deposit_id and nps_request_id included);
  // CMP-05 (_email_blocks_ab.sql): that body plus subject_variant (only 'b', on a campaign's email); rechecked by a diff of the
  // bodies against 021781's
  // TKT-05 owner (1031) א (_ticket_satisfaction_survey.sql, was 42287de8…): that body plus the optional ticket_survey_request_id
  // (type ticket_survey only and always with it, a contact or a lead, email or SMS, no other subject or person, never with a
  // sequence's ids); rechecked by a diff of the bodies
  "app.job_payload_ok": "4a95c81559be0ca9d20f6336ca534bc0",
  // 021377 (_invoice_lookup_by_match.sql, was 0bf68f6e39618b6a1f84822734ca960b): 021355's body; the periodic pull starts 2 days
  // before the last done pull's last day (was 1), so a document held back while its issue request was live is read again.
  "app.queue_invoice_document_pulls": "357ae20979cadad3bc4db3f6bccf1c52",
  // owner (472) ג: 021076's body plus `d.imported_at is null`; GAP-12 follow-up (021943): company rules (the document's one company), rechecked, then the binned contact/deal rule (review L1), rechecked
  "app.scheduled_debt_overdue": "66d32202741d7ba7d1360143d836d62c",
  // owner (472) ג: 021226's body plus `d.imported_at is null` only
  "app.send_collection_reminders": "27487d7641a7239c299eea1855a6032e",
  // owner (472) ג: 021109's body plus `d.imported_at is null` only
  "app.send_promise_breaks": "2c34b5ee392ef0c70cce58936dbaa119",
  "public.accounting_document_imported_clear": "33be79393b4ad313fd2d729093372300",
  // owner (472) ג: 021098's body plus `d.imported_at is null` only
  "public.collection_documents": "dd6b219f616d80b48682f323fe149c76",
  // owner (472) ג: 021096's body plus `d.imported_at is null` only
  "public.customer_debt_summary": "76ae21c845f6be0267a5f4c82f954b01",
  "public.invoice_document_assign": "cc2dd408a5f4c10a0b88ff3e74a78a6b",
  "public.invoice_document_dismiss": "1e2c1f29d42af7e5f3bebf8a0a7753fe",
  // DOC-06 (migration invoice_provider_morning, was 31d23fd240c029285bfaa88c38facb8f): 021355's body; the answer is joined with
  // app.invoice_provider_credentials (`credentials`, left out for the fake). Needs the independent review of DOC-06.
  "public.invoice_documents_claim": "536eef5e5bf1e4c36b5e9615f6cdee2a",
  "public.invoice_documents_import_start": "58aad74704fa258b7e8bd9b0aedbe85c",
  // ANS-645 (_service_role_statement_timeout.sql): only the settings changed (statement_timeout = 60s beside search_path); body, definer and arguments rechecked unchanged
  "public.invoice_documents_record": "85e8d168ca7e4bd60387b2995d3924f4",
  "public.invoice_documents_sync_status": "4c929e3c6d492acc728e4b50b21abf01",
  // owner (472) ג: 021097's body plus `d.imported_at is null` only
  "public.report_debt_aging": "59de07c845905e7a99b323109867857f",
  // owner (472) ג: 021144's body plus `d.imported_at is null` only; review of (927) (_customer_price_review.sql): the quotes part
  // counts an unanswered quote with alternatives at its base plus its cheapest alternative (app.quote_alternatives_floor),
  // rechecked: nothing else changed; MNY-01 follow-up (021944): sample leads left out of `l` (app.sample_lead_ids), rechecked;
  // MNY-01 dormant group (021987): one more CTE and key (app.money_waiting_dormant with the VAT rate), the debts part
  // unchanged, rechecked
  "public.report_money_waiting": "31ce3fb1d1fb5bc30fade3868893c3a8",
};

const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
const maybe = async <T extends object>(q: Query, sql: string, params: unknown[] = []): Promise<T | undefined> => (await q<T>(sql, params)).rows[0];

describe("pulling the provider's documents", () => {
  let owner: U, admin: U, manager: U, member: U, recorder: U, viewer: U, outsider: U;
  let org: string, otherOrg: string;
  let byRef: string, byTax: string, twinA: string, twinB: string, byPhone: string;

  const run = <T>(u: U, fn: (q: Query) => Promise<T>) => asUser(u.id, fn);
  type Job = { id: string; lease: string; kind: string; payload: Record<string, string> };

  // claim exactly the job of a pull, hand any other claimed job back untried
  const claimJobOf = async (pull: string): Promise<Job> => {
    const jobId = (await asAdmin((q) => one<{ j: string }>(q, "select job_id as j from app.invoice_document_pulls where id = $1", [pull]))).j;
    const rows = await asService(async (q) => (await one<{ r: Job[] }>(q, "select public.claim_jobs(array['documents.pull', 'documents.import'], 100) as r")).r);
    for (const other of rows.filter((x) => x.id !== jobId)) {
      await asService((q) => q("select public.finish_job($1, $2, false, null, false, false)", [other.id, other.lease]));
    }
    const job = rows.find((x) => x.id === jobId);
    if (!job) throw new Error("the pull's job was not claimed");
    return job;
  };
  const claimOf = (job: Job) =>
    asService(async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.invoice_documents_claim($1, $2) as r", [job.id, job.lease])).r);
  const record = (job: Job, result: Record<string, unknown>) =>
    asService(async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.invoice_documents_record($1, $2, $3) as r", [job.id, job.lease, JSON.stringify(result)])).r);
  const finish = (job: Job) => asService((q) => q("select public.finish_job($1, $2, true)", [job.id, job.lease]));
  const pullRow = (pull: string) =>
    asAdmin((q) => one<Record<string, unknown>>(q, "select status, error_code, recorded, to_assign, skipped, invalid, fetched, pages, job_id, cursor from app.invoice_document_pulls where id = $1", [pull]));
  // a pull made by hand (the periodic pull's shape) with its job
  const makePull = (kind: "pull" | "import" = "pull", orgId = org) =>
    asAdmin(async (q) => {
      const pull = (await one<{ id: string }>(q, "insert into app.invoice_document_pulls (organization_id, kind, provider, from_date, to_date, requested_by) values ($1, $2, 'fake', current_date - 30, current_date, $3) returning id", [orgId, kind, kind === "import" ? owner.id : null])).id;
      const job = (await one<{ id: string }>(q, "select app.enqueue_job($1, $2, $3) as id", [orgId, kind === "import" ? "documents.import" : "documents.pull", JSON.stringify({ pull_id: pull })])).id;
      await q("update app.invoice_document_pulls set job_id = $1 where id = $2", [job, pull]);
      return pull;
    });
  let seq = 0;
  const doc = (extra: Record<string, unknown> = {}, customer: Record<string, unknown> = {}) => ({
    provider_document_id: `fake_doc_pull_${++seq}_${randomUUID().slice(0, 8)}`,
    type: "tax_invoice",
    number: `P-${seq}-${randomUUID().slice(0, 6)}`,
    date: "2026-11-02",
    total_agorot: 11800,
    net_agorot: 10000,
    vat_agorot: 1800,
    rate_bp: 1800,
    allocation_number: "123456789",
    request_ref: null,
    customer: { ref: null, provider_customer_id: null, name: "לקוח מהספק", tax_id: null, email: null, phone: null, ...customer },
    ...extra,
  });
  const recordedOn = (providerId: string) =>
    asAdmin((q) => maybe<{ id: string; contact_id: string | null; company_id: string | null; created_by: string | null; due_date: string | null; provider: string; imported: boolean }>(q, "select id, contact_id, company_id, created_by, due_date::text, provider, imported_at is not null as imported from public.accounting_documents where provider_document_id = $1", [providerId]));
  const inboxRow = (providerId: string) =>
    asAdmin((q) => maybe<Record<string, unknown>>(q, "select id, status, customer_name, customer_email, document_id from public.invoice_document_inbox where provider_document_id = $1", [providerId]));

  beforeAll(async () => {
    owner = await createUser("pull-owner");
    org = await createOrg(owner.id, "עסק המשיכה");
    admin = await addMember(org, owner.id, "admin", "pull-admin");
    manager = await addMember(org, owner.id, "manager", "pull-manager");
    member = await addMember(org, owner.id, "member", "pull-member");
    viewer = await addMember(org, owner.id, "viewer", "pull-viewer");
    recorder = await addMember(org, owner.id, "member", "pull-recorder");
    outsider = await createUser("pull-outsider");
    otherOrg = await createOrg(outsider.id, "עסק זר");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = '{\"documents\": true}' where organization_id = any($1::uuid[])", [[org, otherOrg]]));
    await run(owner, (q) => q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed')", [org]));
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = '{\"documents\": true, \"granular_permissions\": true}' where organization_id = $1", [org]));
    await run(owner, (q) => q("select public.set_member_permissions($1, $2, $3)", [org, recorder.id, ["documents"]]));
    [byRef, byTax, twinA, twinB, byPhone] = await run(owner, async (q) => {
      const make = async (first: string, extra: string, values: unknown[]) =>
        (await one<{ id: string }>(q, `insert into public.contacts (organization_id, first_name, owner_id${extra}) values ($1, $2, $3${values.map((_, i) => `, $${i + 4}`).join("")}) returning id`, [org, first, owner.id, ...values])).id;
      return [
        // terms that give a due date (DOC-01)
        await make("לפי מזהה", ", payment_terms, payment_days", ["net", 30]),
        await make("לפי עוסק", ", billing_tax_id", ["000000018"]),
        await make("תאום א", ", email", ["same@example.com"]),
        await make("תאום ב", ", email", ["same@example.com"]),
        await make("לפי טלפון", ", phone", ["050-7778899"]),
      ];
    });
    await run(admin, (q) => q("select public.invoice_provider_connect($1, 'fake')", [org]));
    await run(outsider, (q) => q("select public.invoice_provider_connect($1, 'fake')", [otherOrg]));
  });

  afterEach(() =>
    asAdmin(async (q) => {
      await q("update app.invoice_document_pulls set status = 'failed', error_code = 'test', finished_at = now() where status = 'open' and organization_id = any($1::uuid[])", [[org, otherOrg]]);
      await q("update app.jobs set status = 'done', lease_id = null, locked_until = null, finished_at = now() where kind in ('documents.pull', 'documents.import') and status in ('queued', 'running', 'failed')");
    }),
  );

  it("the queue holds the pull's id only (answer (55))", async () => {
    const ok = (payload: unknown) => asAdmin(async (q) => (await one<{ ok: boolean }>(q, "select app.job_payload_ok('documents.pull', $1) as ok", [JSON.stringify(payload)])).ok);
    expect(await ok({ pull_id: randomUUID() })).toBe(true);
    expect(await ok({ pull_id: randomUUID(), organization_id: org })).toBe(false);
    expect(await ok({ pull_id: "x" })).toBe(false);
    expect(await ok({})).toBe(false);
    expect(await asAdmin(async (q) => (await one<{ k: string[] }>(q, "select app.job_kinds() as k")).k)).toEqual(expect.arrayContaining(["documents.pull", "documents.import"]));
  });

  it("matches each document to ONE contact, keeps the rest to assign, and never takes a document twice", async () => {
    const pull = await makePull();
    const job = await claimJobOf(pull);
    const claim = await claimOf(job);
    expect(claim).toMatchObject({ pull_id: pull, kind: "pull", provider: "fake", cursor: null, page_size: 100 });
    // nothing of a customer in the claim
    expect(Object.keys(claim).sort()).toEqual(["cursor", "from", "kind", "page_size", "provider", "pull_id", "to"]);

    // a hand-recorded document of the same type and number (DOC-01)
    const hand = await run(owner, async (q) => (await one<{ n: string }>(q, "insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot) values ($1, $2, 'receipt', $3, 500) returning number as n", [org, byRef, `HAND-${randomUUID().slice(0, 6)}`])).n);
    const docs = {
      ref: doc({ due_date: "2026-11-10" }, { ref: `contact:${byRef}` }),
      tax: doc({ type: "receipt", allocation_number: null, net_agorot: null, vat_agorot: null, rate_bp: null }, { tax_id: "000-000-018" }),
      twins: doc({}, { email: "SAME@example.com" }),
      phone: doc({ type: "proforma", allocation_number: null }, { phone: "+972 50 777 8899" }),
      nobody: doc({}, { name: "מישהו אחר", email: "nobody@example.com", phone: "03-0000000", tax_id: "999999999" }),
      handDup: doc({ type: "receipt", number: hand, allocation_number: null, net_agorot: null, vat_agorot: null, rate_bp: null }, { ref: `contact:${byRef}` }),
      bad: { provider_document_id: "", type: "invoice", number: "1", date: "nope", total_agorot: -1 },
    };
    const page = [docs.ref, docs.tax, docs.twins, docs.phone, docs.nobody, docs.handDup, docs.bad];
    const answer = await record(job, { ok: true, documents: page, next_cursor: null });
    // review item 3: the malformed one is counted on its own and logged by its provider id only
    expect(answer).toMatchObject({ status: "done", recorded: 3, to_assign: 2, skipped: 1, invalid: 1 });
    await finish(job);

    // a periodic pull's document is an ordinary one: the provider's due date, no imported mark
    expect(await recordedOn(docs.ref.provider_document_id)).toMatchObject({ contact_id: byRef, created_by: null, due_date: "2026-11-10", provider: "fake", imported: false });
    expect(await recordedOn(docs.tax.provider_document_id)).toMatchObject({ contact_id: byTax });
    expect(await recordedOn(docs.phone.provider_document_id)).toMatchObject({ contact_id: byPhone });
    // two contacts share the email: the safe side is a person's choice
    expect(await recordedOn(docs.twins.provider_document_id)).toBeUndefined();
    expect(await asAdmin((q) => count(q, "select 1 from public.accounting_documents where contact_id = any($1::uuid[])", [[twinA, twinB]]))).toBe(0);
    expect(await inboxRow(docs.twins.provider_document_id)).toMatchObject({ status: "open", customer_email: "same@example.com" });
    expect(await inboxRow(docs.nobody.provider_document_id)).toMatchObject({ status: "open", customer_name: "מישהו אחר" });
    expect(await recordedOn(docs.handDup.provider_document_id)).toBeUndefined();
    expect(await inboxRow(docs.handDup.provider_document_id)).toBeUndefined();
    expect(await pullRow(pull)).toMatchObject({ status: "done", recorded: 3, to_assign: 2, skipped: 1, invalid: 1, fetched: 7, pages: 1 });
    const logged = await asAdmin(async (q) => (await q<{ details: Record<string, unknown> }>("select details from app.platform_log where action = 'invoice_documents.invalid' and organization_id = $1", [org])).rows);
    expect(logged.map((l) => l.details)).toEqual([{ pull_id: pull, provider_document_id: null }]);
    // one notice to the active owners and admins, counts only
    const told = await asAdmin(async (q) =>
      (await q<{ user_id: string; body: string }>("select user_id, body from public.notifications where organization_id = $1 and entity_type = 'invoice_inbox'", [org])).rows,
    );
    expect(told.map((x) => x.user_id).sort()).toEqual([owner.id, admin.id].sort());
    expect(told[0].body).not.toContain("מישהו");

    // the same documents again: all known
    const again = await makePull();
    const job2 = await claimJobOf(again);
    await claimOf(job2);
    expect(await record(job2, { ok: true, documents: page.slice(0, 5), next_cursor: null })).toMatchObject({ recorded: 0, to_assign: 0, skipped: 5 });
    await finish(job2);
    expect(await asAdmin((q) => count(q, "select 1 from public.accounting_documents where provider_document_id = $1", [docs.ref.provider_document_id]))).toBe(1);
  });

  it("owner (473) ג: a document whose customer matches ONE company is recorded on the company", async () => {
    const company = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.companies (organization_id, name, tax_id) values ($1, 'חברה מהספק', '514000009') returning id", [org])).id);
    const pull = await makePull();
    const job = await claimJobOf(pull);
    await claimOf(job);
    const byTaxId = doc({}, { name: "חברה", tax_id: "514000009" });
    const byCompanyRef = doc({ type: "receipt", allocation_number: null, net_agorot: null, vat_agorot: null, rate_bp: null }, { ref: `company:${company}` });
    expect(await record(job, { ok: true, documents: [byTaxId, byCompanyRef], next_cursor: null })).toMatchObject({ recorded: 2 });
    await finish(job);
    expect(await recordedOn(byTaxId.provider_document_id)).toMatchObject({ contact_id: null, company_id: company });
    expect(await recordedOn(byCompanyRef.provider_document_id)).toMatchObject({ contact_id: null, company_id: company });
    // the company's readers read it (an owner here)
    expect(await run(owner, (q) => count(q, "select 1 from public.accounting_documents where company_id = $1", [company]))).toBe(2);
  });

  it("a document this system asked the provider for is left to invoice.issue (its request id or its provider id)", async () => {
    const requestId = randomUUID();
    const pull = await makePull();
    const job = await claimJobOf(pull);
    await claimOf(job);
    // two request rows of this business: one names the document by its request id, the other by its provider id
    const byProviderId = `fake_doc_req_${randomUUID().slice(0, 8)}`;
    await asAdmin((q) =>
      q(
        `insert into app.invoice_issue_requests (id, organization_id, idempotency_key, provider, requested_by, source, payload, status, provider_document_id)
         values ($1, $2, $3, 'fake', $4, '{}'::jsonb, '{}'::jsonb, 'failed', null), (gen_random_uuid(), $2, $5, 'fake', $4, '{}'::jsonb, '{}'::jsonb, 'unrecorded', $6)`,
        [requestId, org, randomUUID(), owner.id, randomUUID(), byProviderId],
      ),
    );
    const byRequest = doc({ request_ref: requestId }, { ref: `contact:${byRef}` });
    const byId = doc({ provider_document_id: byProviderId }, { ref: `contact:${byRef}` });
    expect(await record(job, { ok: true, documents: [byRequest, byId], next_cursor: null })).toMatchObject({ recorded: 0, to_assign: 0, skipped: 2 });
    await finish(job);
    expect(await recordedOn(byRequest.provider_document_id)).toBeUndefined();
    expect(await recordedOn(byProviderId)).toBeUndefined();
  });

  // owner (477), _invoice_pull_short_ref.sql: Morning documents print "אסמכתא: <first 10 hex of the request id>"
  it("a short request ref: one request starting with it, or two, = left to invoice.issue; an unknown one = the normal match", async () => {
    const hex = (n: number) => randomUUID().replace(/-/g, "").slice(0, n);
    // a request id whose first 10 hex are the given prefix (8 + 2 of the second group)
    const idWith = (prefix: string) => `${prefix.slice(0, 8)}-${prefix.slice(8, 10)}${hex(2)}-4${hex(3)}-8${hex(3)}-${hex(12)}`.toLowerCase();
    // always holds a letter, so its lower-case form below differs (ten digits made the test fail about 1 run in 100)
    const single = `A${hex(9)}`.toUpperCase();
    const shared = hex(10).toUpperCase();
    const ids = [idWith(single), idWith(shared), idWith(shared)];
    await asAdmin((q) =>
      q(
        `insert into app.invoice_issue_requests (id, organization_id, idempotency_key, provider, requested_by, source, payload, status, provider_document_id)
         select x.id::uuid, $2, gen_random_uuid(), 'fake', $3, '{}'::jsonb, '{}'::jsonb, 'failed', null from unnest($1::text[]) x(id)`,
        [ids, org, owner.id],
      ),
    );
    const kind = (ref: string | null) => asAdmin(async (q) => (await one<{ k: string | null }>(q, "select app.invoice_request_ref_kind($1) as k", [ref])).k);
    expect(await kind(single)).toBe("short");
    const pull = await makePull();
    const job = await claimJobOf(pull);
    await claimOf(job);
    const byShort = doc({ request_ref: single }, { ref: `contact:${byRef}` });
    const ambiguous = doc({ request_ref: shared }, { ref: `contact:${byRef}` });
    const unknown = doc({ request_ref: hex(10).toUpperCase() }, { ref: `contact:${byRef}` });
    // a lower-case 10-hex is not the short form (requestRefOf answers upper case only): the normal match
    const notShort = doc({ request_ref: single.toLowerCase() }, { ref: `contact:${byRef}` });
    expect(await record(job, { ok: true, documents: [byShort, ambiguous, unknown, notShort], next_cursor: null })).toMatchObject({ recorded: 2, skipped: 2 });
    await finish(job);
    expect(await recordedOn(byShort.provider_document_id)).toBeUndefined();
    expect(await recordedOn(ambiguous.provider_document_id)).toBeUndefined();
    expect(await inboxRow(ambiguous.provider_document_id)).toBeUndefined();
    expect(await recordedOn(unknown.provider_document_id)).toMatchObject({ contact_id: byRef });
    expect(await recordedOn(notShort.provider_document_id)).toMatchObject({ contact_id: byRef });
  });

  // owner (477) ג (_invoice_lookup_by_match.sql): nothing of a request is printed on a Morning document any more, so a document
  // that matches exactly an issue request of ours that is not recorded yet and may still be (same customer, day, type, total)
  // is left to invoice.issue; the issue's lookup is handed the ids already recorded here (app.invoice_issue_match_of)
  describe("owner (477) ג: an unrecorded live request of the same customer, day, type and total", () => {
    const madeRequests: string[] = [];
    // a request of this business with its invoice.issue job, as invoice_issue_open leaves it (the parts the rules read)
    const request = (payload: Record<string, unknown>, over: { status?: string; error?: string | null; providerId?: string | null; jobStatus?: string; attempts?: number } = {}) =>
      asAdmin(async (q) => {
        const id = randomUUID();
        const job = (await one<{ id: string }>(q, "select app.enqueue_job($1, 'invoice.issue', $2) as id", [org, JSON.stringify({ request_id: id })])).id;
        // a request that may be at Morning was claimed at least once (review M4); attempts 0 = never tried
        await q("update app.jobs set attempts = $1 where id = $2", [over.attempts ?? 1, job]);
        if (over.jobStatus) await q("update app.jobs set status = $1, finished_at = now() where id = $2", [over.jobStatus, job]);
        await q(
          `insert into app.invoice_issue_requests (id, organization_id, idempotency_key, provider, requested_by, source, payload, status, error_code, provider_document_id, job_id)
           values ($1, $2, gen_random_uuid(), 'fake', $3, '{}'::jsonb, $4, $5, $6, $7, $8)`,
          [id, org, owner.id, JSON.stringify(payload), over.status ?? "pending", over.error ?? null, over.providerId ?? null, job],
        );
        madeRequests.push(id);
        return id;
      });
    const payload = (contact: string, total = 23600, over: Record<string, unknown> = {}) => ({
      doc_type: "tax_invoice",
      doc_date: "2026-11-03",
      totals: { net_agorot: total - 3600, vat_agorot: 3600, total_agorot: total, rate_bp: 1800, prices_include_vat: false },
      customer: { external_ref: `contact:${contact}`, name: "x", tax_id: null, address: null, email: null, is_business: false },
      ...over,
    });
    const matchOf = (id: string) =>
      asAdmin(async (q) => (await one<{ m: Record<string, unknown> }>(q, "select app.invoice_issue_match_of(r) as m from app.invoice_issue_requests r where r.id = $1", [id])).m);

    afterAll(() =>
      asAdmin(async (q) => {
        await q("update app.invoice_issue_requests set status = 'failed', error_code = 'test', finished_at = now() where id = any($1::uuid[])", [madeRequests]);
        await q("update app.jobs set status = 'done', lease_id = null, locked_until = null, finished_at = now() where kind = 'invoice.issue' and payload ->> 'request_id' = any($1::text[])", [madeRequests]);
      }),
    );

    it("one matching request, or two: the document is skipped, whatever its customer unless it proves another; a recorded, ended or different request does not hold it", async () => {
      const keptClient = `cli_${randomUUID().slice(0, 8)}`;
      await asAdmin((q) =>
        q("insert into app.invoice_provider_customers (organization_id, provider, contact_id, provider_customer_id, details_sha256) values ($1, 'fake', $2, $3, $4)", [org, byTax, keptClient, "0".repeat(64)]),
      );
      await request(payload(byRef));
      await request(payload(byPhone, 34000));
      await request(payload(byPhone, 34000));
      // the late state (closed while its job may still run a lookup) still holds it
      await request(payload(byTax, 45000), { status: "unrecorded", error: "closed" });
      // a request that already knows its provider id, or whose job can no longer run, or that ended final, holds nothing
      await request(payload(byRef, 56000), { providerId: `fake_doc_known_${randomUUID().slice(0, 8)}` });
      await request(payload(byRef, 67000), { jobStatus: "dead" });
      await request(payload(byRef, 78000), { status: "unrecorded", error: "check_provider" });
      // review H1: a total within 100 agorot of the request's (Morning may round differently) is held back too
      await request(payload(byRef, 89000));
      // review M4: a request whose job was never claimed cannot be at Morning: it holds nothing
      await request(payload(byRef, 91000), { attempts: 0 });

      const pull = await makePull();
      const job = await claimJobOf(pull);
      await claimOf(job);
      const day = { date: "2026-11-03", net_agorot: null, vat_agorot: null, rate_bp: null };
      const docs = {
        one: doc({ ...day, total_agorot: 23600 }, { ref: `contact:${byRef}` }),
        two: doc({ ...day, total_agorot: 34000 }, { ref: `contact:${byPhone}` }),
        // matched by the provider customer id kept for the request's customer (no ref on it)
        byClient: doc({ ...day, total_agorot: 45000 }, { provider_customer_id: keptClient }),
        otherAmount: doc({ ...day, total_agorot: 23701 }, { ref: `contact:${byRef}` }),
        // another day (only the request's own day is held)
        otherDay: doc({ date: "2026-11-05", total_agorot: 23600, net_agorot: null, vat_agorot: null, rate_bp: null }, { ref: `contact:${byRef}` }),
        // delta review H-1 (a): Morning does not echo our accountingKey: a document under a client we never learnt, or a ref of
        // no customer here, is held back all the same; re-review: only on the request's own day (a neighbouring day is not held)
        unknownClient: doc({ ...day, total_agorot: 23600 }, { provider_customer_id: `cli_unknown_${randomUUID().slice(0, 8)}` }),
        unknownRef: doc({ ...day, total_agorot: 34000 }, { ref: `contact:${randomUUID()}` }),
        adjacentDay: doc({ date: "2026-11-02", total_agorot: 23600, net_agorot: null, vat_agorot: null, rate_bp: null }, { name: "לקוח חדש" }),
        otherType: doc({ ...day, type: "proforma", allocation_number: null, total_agorot: 23600 }, { ref: `contact:${byRef}` }),
        otherCustomer: doc({ ...day, total_agorot: 23600 }, { ref: `contact:${byTax}` }),
        known: doc({ ...day, total_agorot: 56000 }, { ref: `contact:${byRef}` }),
        dead: doc({ ...day, total_agorot: 67000 }, { ref: `contact:${byRef}` }),
        final: doc({ ...day, total_agorot: 78000 }, { ref: `contact:${byRef}` }),
        near: doc({ ...day, total_agorot: 89050 }, { ref: `contact:${byRef}` }),
        farther: doc({ ...day, total_agorot: 89101 }, { ref: `contact:${byRef}` }),
        neverTried: doc({ ...day, total_agorot: 91000 }, { ref: `contact:${byRef}` }),
      };
      const answer = await record(job, { ok: true, documents: Object.values(docs), next_cursor: null });
      expect(answer).toMatchObject({ recorded: 9, skipped: 6, to_assign: 1 });
      await finish(job);
      expect(await inboxRow(docs.adjacentDay.provider_document_id)).toMatchObject({ status: "open" });
      for (const skipped of [docs.one, docs.two, docs.byClient, docs.near, docs.unknownClient, docs.unknownRef]) {
        expect(await recordedOn(skipped.provider_document_id)).toBeUndefined();
        expect(await inboxRow(skipped.provider_document_id)).toBeUndefined();
      }
      expect(await recordedOn(docs.otherAmount.provider_document_id)).toMatchObject({ contact_id: byRef });
      expect(await recordedOn(docs.otherDay.provider_document_id)).toMatchObject({ contact_id: byRef });
      expect(await recordedOn(docs.otherType.provider_document_id)).toMatchObject({ contact_id: byRef });
      expect(await recordedOn(docs.otherCustomer.provider_document_id)).toMatchObject({ contact_id: byTax });
      for (const taken of [docs.known, docs.dead, docs.final, docs.farther, docs.neverTried]) expect(await recordedOn(taken.provider_document_id)).toMatchObject({ contact_id: byRef });
    });

    it("re-review: a document held back while its request is live is recorded by a later pull once the request ended", async () => {
      const id = await request(payload(byRef, 31300, { doc_date: "2026-11-12" }));
      const held = doc({ date: "2026-11-12", total_agorot: 31300, net_agorot: null, vat_agorot: null, rate_bp: null }, { ref: `contact:${byRef}` });
      const first = await makePull();
      const job1 = await claimJobOf(first);
      await claimOf(job1);
      expect(await record(job1, { ok: true, documents: [held], next_cursor: null })).toMatchObject({ recorded: 0, skipped: 1 });
      await finish(job1);
      // nothing is kept of a held document: the next read takes it afresh
      expect(await recordedOn(held.provider_document_id)).toBeUndefined();
      expect(await inboxRow(held.provider_document_id)).toBeUndefined();
      // the request ends (its job can no longer run)
      await asAdmin(async (q) => {
        await q("update app.invoice_issue_requests set status = 'unrecorded', error_code = 'check_provider', finished_at = now() where id = $1", [id]);
        await q("update app.jobs set status = 'done', lease_id = null, locked_until = null, finished_at = now() where kind = 'invoice.issue' and payload ->> 'request_id' = $1", [id]);
      });
      const second = await makePull();
      const job2 = await claimJobOf(second);
      await claimOf(job2);
      expect(await record(job2, { ok: true, documents: [held], next_cursor: null })).toMatchObject({ recorded: 1, skipped: 0 });
      await finish(job2);
      expect(await recordedOn(held.provider_document_id)).toMatchObject({ contact_id: byRef });
    });

    it("the claim's match lists only the provider ids other requests hold (business-wide, the day ± 1); never pulled or inbox documents", async () => {
      const day = "2026-11-08";
      const mine = await request(payload(byRef, 11800, { doc_date: day }));
      // ids other issue requests of the business hold, whatever their customer: the day, the day before and after, listed;
      // two days away or another type, not
      const held = (tag: string) => `fake_doc_${tag}_${randomUUID().slice(0, 8)}`;
      const ids = { sameDay: held("same"), dayBefore: held("before"), dayAfter: held("after"), twoDays: held("two"), otherType: held("type") };
      await request(payload(byTax, 99900, { doc_date: day }), { status: "unrecorded", error: "cannot_record", providerId: ids.sameDay });
      await request(payload(byPhone, 5000, { doc_date: "2026-11-07" }), { status: "failed", error: "x", providerId: ids.dayBefore });
      await request(payload(byRef, 7000, { doc_date: "2026-11-09" }), { status: "failed", error: "x", providerId: ids.dayAfter });
      await request(payload(byRef, 7000, { doc_date: "2026-11-10" }), { status: "failed", error: "x", providerId: ids.twoDays });
      await request(payload(byRef, 7000, { doc_date: day, doc_type: "proforma" }), { status: "failed", error: "x", providerId: ids.otherType });
      // delta review H-1 (b): a document the pull recorded, and one it keeps in the inbox, are never listed
      const pull = await makePull();
      const job = await claimJobOf(pull);
      await claimOf(job);
      const pulled = doc({ date: day, total_agorot: 55500, net_agorot: null, vat_agorot: null, rate_bp: null }, { ref: `contact:${byTax}` });
      const inbox = doc({ date: day, total_agorot: 66600, net_agorot: null, vat_agorot: null, rate_bp: null }, { name: "לא ידוע", email: "nobody-477@example.com" });
      expect(await record(job, { ok: true, documents: [pulled, inbox], next_cursor: null })).toMatchObject({ recorded: 1, to_assign: 1 });
      await finish(job);
      expect(await recordedOn(pulled.provider_document_id)).toMatchObject({ contact_id: byTax });
      expect(await inboxRow(inbox.provider_document_id)).toMatchObject({ status: "open" });
      const match = await matchOf(mine);
      expect(match).toMatchObject({ type: "tax_invoice", date: day, total_agorot: 11800, customer_ref: `contact:${byRef}`, kept_client_id: null, original_provider_document_id: null });
      expect([...(match.recorded_ids as string[])].sort()).toEqual([ids.sameDay, ids.dayBefore, ids.dayAfter].sort());
      // once erased, the request names no customer
      await asAdmin((q) => q("update app.invoice_issue_requests set customer_erased_at = now() where id = $1", [mine]));
      expect((await matchOf(mine)).customer_ref).toBeNull();
    });
  });

  it("app.invoice_request_ref_kind answers the shared fixture (requestRefKind in morning-api.ts reads the same file)", async () => {
    for (const c of REF_KINDS.kinds) {
      expect(await asAdmin(async (q) => (await one<{ k: string | null }>(q, "select app.invoice_request_ref_kind($1) as k", [c.ref])).k), String(c.ref)).toBe(c.kind);
    }
  });

  it("pages: a next cursor queues the next page as its own job (ids only), up to the run's limit", async () => {
    const pull = await makePull();
    const job = await claimJobOf(pull);
    await claimOf(job);
    expect(await record(job, { ok: true, documents: [doc({}, { ref: `contact:${byRef}` })], next_cursor: "100" })).toMatchObject({ status: "more" });
    await finish(job);
    const row = await pullRow(pull);
    expect(row).toMatchObject({ status: "open", cursor: "100", pages: 1 });
    expect(row.job_id).not.toBe(job.id);
    const next = await claimJobOf(pull);
    expect(next.payload).toEqual({ pull_id: pull });
    expect(await claimOf(next)).toMatchObject({ cursor: "100" });
    // the stale job of the first page is refused
    expect(await claimOf(job)).toEqual({ refused: "stale" });
    expect(await record(next, { ok: true, documents: [], next_cursor: null })).toMatchObject({ status: "done" });
    await finish(next);
    // a run stops at 20 pages: the pull keeps its range and cursor and the next pg_cron run continues it (no gap)
    const limited = await makePull();
    await asAdmin((q) => q("update app.invoice_document_pulls set run_pages = 19 where id = $1", [limited]));
    const lj = await claimJobOf(limited);
    await claimOf(lj);
    expect(await record(lj, { ok: true, documents: [], next_cursor: "5" })).toMatchObject({ status: "waiting" });
    await finish(lj);
    expect(await pullRow(limited)).toMatchObject({ status: "open", cursor: "5", job_id: null });
    await asAdmin((q) => q("update app.job_kind_seen set last_claimed_at = now() where kind = 'documents.pull'"));
    await asAdmin((q) => q("select app.queue_invoice_document_pulls()"));
    const resumed = await pullRow(limited);
    expect(resumed.job_id).not.toBeNull();
    const rj = await claimJobOf(limited);
    expect(await claimOf(rj)).toMatchObject({ cursor: "5" });
    expect(await record(rj, { ok: true, documents: [], next_cursor: null })).toMatchObject({ status: "done" });
    await finish(rj);
  });

  it("a provider failure: retried by the queue, then the pull ends failed; a final one ends it at once", async () => {
    const pull = await makePull();
    const job = await claimJobOf(pull);
    await claimOf(job);
    expect(await record(job, { ok: false, code: "timeout", final: false })).toEqual({ status: "pending" });
    expect(await record(job, { ok: false, code: "auth:invalid_key", final: true })).toMatchObject({ status: "failed", code: "auth:invalid_key" });
    await finish(job);
    expect(await pullRow(pull)).toMatchObject({ status: "failed", error_code: "auth:invalid_key" });
    // a failed import tells the owners and admins once, so they can start it again
    const imp = await makePull("import");
    const ij = await claimJobOf(imp);
    await claimOf(ij);
    expect(await record(ij, { ok: false, code: "refused_x", final: true })).toMatchObject({ status: "failed" });
    await finish(ij);
    const told = await asAdmin(async (q) =>
      (await q<{ user_id: string }>("select user_id from public.notifications where organization_id = $1 and title = 'קליטת המסמכים הקודמים מספק החשבוניות נעצרה'", [org])).rows.map((r) => r.user_id).sort(),
    );
    expect(told).toEqual([owner.id, admin.id].sort());
  });

  it("the stale sweep ends a pull whose job ended or that made no progress, so the next pull or import can start", async () => {
    const pull = await makePull();
    const job = await asAdmin(async (q) => (await one<{ j: string }>(q, "select job_id as j from app.invoice_document_pulls where id = $1", [pull])).j);
    await asAdmin((q) => q("update app.jobs set status = 'dead', finished_at = now() where id = $1", [job]));
    const imp = await makePull("import");
    await asAdmin((q) => q("update app.invoice_document_pulls set progress_at = now() - interval '7 hours', job_id = null where id = $1", [imp]));
    await asAdmin((q) => q("select app.invoice_document_pulls_sweep()"));
    expect(await pullRow(pull)).toMatchObject({ status: "failed", error_code: "job_ended" });
    expect(await pullRow(imp)).toMatchObject({ status: "failed", error_code: "stale" });
    // a job waiting for its retry is left alone
    const waiting = await makePull();
    const wj = await asAdmin(async (q) => (await one<{ j: string }>(q, "select job_id as j from app.invoice_document_pulls where id = $1", [waiting])).j);
    await asAdmin((q) => q("update app.jobs set status = 'failed' where id = $1", [wj]));
    await asAdmin((q) => q("select app.invoice_document_pulls_sweep()"));
    expect(await pullRow(waiting)).toMatchObject({ status: "open" });
  });

  it("the claim ends the pull when the business is no longer connected, or lost the key", async () => {
    const pull = await makePull();
    await run(admin, (q) => q("select public.invoice_provider_disconnect($1)", [org]));
    try {
      const job = await claimJobOf(pull);
      expect(await claimOf(job)).toEqual({ refused: "invoice:not_connected" });
      await finish(job);
      expect(await pullRow(pull)).toMatchObject({ status: "failed", error_code: "invoice:not_connected" });
    } finally {
      await run(admin, (q) => q("select public.invoice_provider_connect($1, 'fake')", [org]));
    }
    const second = await makePull();
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = '{\"documents\": false}' where organization_id = $1", [org]));
    try {
      const job = await claimJobOf(second);
      expect(await claimOf(job)).toEqual({ refused: "feature:documents" });
      await finish(job);
    } finally {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = '{\"documents\": true, \"granular_permissions\": true}' where organization_id = $1", [org]));
    }
  });

  it("only the worker (service_role) claims and records", async () => {
    for (const u of [owner, admin, outsider]) {
      expect((await pgError(run(u, (q) => q("select public.invoice_documents_claim($1, $2)", [randomUUID(), randomUUID()])))).code, u.email).toBe("42501");
      expect((await pgError(run(u, (q) => q("select public.invoice_documents_record($1, $2, '{}')", [randomUUID(), randomUUID()])))).code, u.email).toBe("42501");
    }
  });

  describe("the history of the first connection (DOC-12)", () => {
    it("owners and admins start it once per provider; nobody else", async () => {
      for (const u of [manager, member, viewer, outsider]) {
        expect((await pgError(run(u, (q) => q("select public.invoice_documents_import_start($1, 12)", [org])))).code, u.email).toBe("42501");
      }
      expect((await pgError(run(owner, (q) => q("select public.invoice_documents_import_start($1, 0)", [org])))).hint).toBe("invoice_import:months");
      expect((await pgError(run(owner, (q) => q("select public.invoice_documents_import_start($1, 85)", [org])))).hint).toBe("invoice_import:months");
      const pull = await run(owner, async (q) => (await one<{ id: string }>(q, "select public.invoice_documents_import_start($1, 12) as id", [org])).id);
      const row = await asAdmin((q) => one<{ kind: string; from_date: string; to_date: string; requested_by: string }>(q, "select kind, from_date::text, to_date::text, requested_by from app.invoice_document_pulls where id = $1", [pull]));
      expect(row).toMatchObject({ kind: "import", requested_by: owner.id });
      // review item 2 (delta review): it ends the day before the connection's day, where the periodic pulls begin
      const connectedDay = await asAdmin((q) => one<{ d: string }>(q, "select ((s.connected_at at time zone app.intake_zone(o.timezone))::date - 1)::text as d from public.invoice_provider_settings s join public.organizations o on o.id = s.organization_id where s.organization_id = $1", [org]));
      expect(row.to_date).toBe(connectedDay.d);
      expect((await pgError(run(admin, (q) => q("select public.invoice_documents_import_start($1, 12)", [org])))).hint).toBe("invoice_import:exists");

      const job = await claimJobOf(pull);
      expect(job.kind).toBe("documents.import");
      expect(await claimOf(job)).toMatchObject({ kind: "import" });
      const old = doc({ date: "2026-01-15" }, { ref: `contact:${byRef}` });
      // a document the provider answers past the import's last day is current: recorded, never marked
      const current = doc({ date: row.to_date.replace(/^(\d{4})-(\d{2})-(\d{2})$/, (_m, y, mo, d) => new Date(Date.UTC(+y, +mo - 1, +d + 1)).toISOString().slice(0, 10)) }, { ref: `contact:${byRef}` });
      expect(await record(job, { ok: true, documents: [old, current], next_cursor: null })).toMatchObject({ status: "done", recorded: 2 });
      await finish(job);
      // the importer is the recorder; 12 months of documents run no "document recorded" automation (marked as automation)
      // owner (472) ג: an imported document carries the mark
      expect(await recordedOn(old.provider_document_id)).toMatchObject({ created_by: owner.id, imported: true });
      expect(await recordedOn(current.provider_document_id)).toMatchObject({ imported: false });
      const events = await asAdmin(async (q) =>
        (await q<{ origin: string | null }>("select payload ->> 'origin' as origin from public.outbox_events where organization_id = $1 and event_type = 'document_recorded' and payload ->> 'document_id' = (select id::text from public.accounting_documents where provider_document_id = $2)", [org, old.provider_document_id])).rows,
      );
      expect(events.length).toBeGreaterThan(0);
      expect(events.every((e) => e.origin === "automation")).toBe(true);
      // done: never again for this provider
      expect((await pgError(run(owner, (q) => q("select public.invoice_documents_import_start($1, 12)", [org])))).hint).toBe("invoice_import:exists");
    });

    it("the sync card: counts only, for those who record documents", async () => {
      const status = await run(manager, async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.invoice_documents_sync_status($1) as r", [org])).r);
      expect(status).toMatchObject({ allowed: true, provider: "fake" });
      expect((status.import as Record<string, unknown>).status).toBe("done");
      expect(JSON.stringify(status)).not.toContain("לקוח");
      expect(await run(recorder, async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.invoice_documents_sync_status($1) as r", [org])).r)).toMatchObject({ allowed: true });
      for (const u of [member, viewer, outsider]) {
        expect(await run(u, async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.invoice_documents_sync_status($1) as r", [org])).r), u.email).toEqual({ allowed: false });
      }
    });
  });

  describe("assigning (DOC-11 'לשיוך')", () => {
    let item: string;
    beforeAll(async () => {
      const pull = await makePull();
      const job = await claimJobOf(pull);
      await claimOf(job);
      const d = doc({}, { name: "לשיוך", email: "assign-me@example.com" });
      await record(job, { ok: true, documents: [d], next_cursor: null });
      await finish(job);
      item = String((await inboxRow(d.provider_document_id))!.id);
    });

    it("those who record documents assign it to a contact they read; it is recorded there and the details are cleared", async () => {
      // owner (475) א: whoever records documents (a member with the `documents` grant too); not a member without it
      for (const u of [member, viewer, outsider]) {
        expect((await pgError(run(u, (q) => q("select public.invoice_document_assign($1, $2, $3)", [org, item, byTax])))).code, u.email).toBe("42501");
      }
      expect(await run(recorder, (q) => count(q, "select 1 from public.invoice_document_inbox where organization_id = $1", [org]))).toBeGreaterThan(0);
      expect(await run(member, (q) => count(q, "select 1 from public.invoice_document_inbox where organization_id = $1", [org]))).toBe(0);
      // another business's item, or a contact of another business
      expect((await pgError(run(outsider, (q) => q("select public.invoice_document_assign($1, $2, $3)", [otherOrg, item, byTax])))).code).toBe("42501");
      const foreign = await run(outsider, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'זר') returning id", [otherOrg])).id);
      expect((await pgError(run(manager, (q) => q("select public.invoice_document_assign($1, $2, $3)", [org, item, foreign])))).hint).toBe("invoice_inbox:contact");
      const docId = await run(manager, async (q) => (await one<{ id: string }>(q, "select public.invoice_document_assign($1, $2, $3) as id", [org, item, byTax])).id);
      const recorded = await asAdmin((q) => one<{ contact_id: string; created_by: string; provider: string; imported: boolean }>(q, "select contact_id, created_by, provider, imported_at is not null as imported from public.accounting_documents where id = $1", [docId]));
      expect(recorded).toEqual({ contact_id: byTax, created_by: manager.id, provider: "fake", imported: false });
      // the audit names the person who assigned
      const actors = await asAdmin(async (q) =>
        (await q<{ actor_id: string | null }>("select actor_id from public.audit_log where entity_type = 'accounting_documents' and entity_id = $1", [docId])).rows.map((r) => r.actor_id),
      );
      expect(actors).toEqual([manager.id]);
      const row = await asAdmin((q) => one<Record<string, unknown>>(q, "select status, document_id, customer_name, customer_email, details_cleared_at from public.invoice_document_inbox where id = $1", [item]));
      expect(row).toMatchObject({ status: "assigned", document_id: docId, customer_name: null, customer_email: null });
      expect(row.details_cleared_at).not.toBeNull();
      expect((await pgError(run(manager, (q) => q("select public.invoice_document_assign($1, $2, $3)", [org, item, byTax])))).hint).toBe("invoice_inbox:handled");
      expect((await pgError(run(manager, (q) => q("select public.invoice_document_dismiss($1, $2, 'x')", [org, item])))).hint).toBe("invoice_inbox:handled");
    });

    it("a row whose document was recorded meanwhile answers a clean hint, never a raw unique violation", async () => {
      const pull = await makePull();
      const job = await claimJobOf(pull);
      await claimOf(job);
      const d = doc({}, { name: "במקביל" });
      await record(job, { ok: true, documents: [d], next_cursor: null });
      await finish(job);
      const id = String((await inboxRow(d.provider_document_id))!.id);
      await asAdmin((q) =>
        q("insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot, provider, provider_document_id) values ($1, $2, 'receipt', $3, 10, 'fake', $4)", [org, byTax, `RACE-${randomUUID().slice(0, 6)}`, d.provider_document_id]),
      );
      expect((await pgError(run(owner, (q) => q("select public.invoice_document_assign($1, $2, $3)", [org, id, byTax])))).hint).toBe("invoice_inbox:recorded");
      // and the pull that sees it again answers known, never a second inbox row
      const again = await makePull();
      const aj = await claimJobOf(again);
      await claimOf(aj);
      expect(await record(aj, { ok: true, documents: [d], next_cursor: null })).toMatchObject({ to_assign: 0, skipped: 1 });
      await finish(aj);
    });

    it("a contact's purge clears the provider's details of open rows holding its addresses (before a privacy erasure)", async () => {
      const gone = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, email, phone) values ($1, 'למחיקה', 'erase-me@example.com', '052-1234567') returning id", [org])).id);
      const pull = await makePull();
      const job = await claimJobOf(pull);
      await claimOf(job);
      // two contacts share neither: both rows wait; then the contact is purged
      const byMail = doc({}, { name: "לפי מייל", email: "Erase-Me@example.com", ref: "company:x" });
      const byTel = doc({}, { name: "לפי טלפון", phone: "+972521234567", tax_id: "123" });
      await asAdmin((q) => q("insert into public.contacts (organization_id, first_name, email) values ($1, 'כפיל', 'erase-me@example.com')", [org]));
      await asAdmin((q) => q("insert into public.contacts (organization_id, first_name, phone) values ($1, 'כפיל טלפון', '052-1234567')", [org]));
      await record(job, { ok: true, documents: [byMail, byTel], next_cursor: null });
      await finish(job);
      expect(await inboxRow(byMail.provider_document_id)).toMatchObject({ status: "open", customer_name: "לפי מייל" });
      await asAdmin((q) => q("delete from public.contacts where id = $1", [gone]));
      expect(await inboxRow(byMail.provider_document_id)).toMatchObject({ status: "open", customer_name: null, customer_email: null });
      expect(await inboxRow(byTel.provider_document_id)).toMatchObject({ status: "open", customer_name: null });
    });

    it("review item 8: a lead's or a company's purge clears the details of rows holding its tax id, email or phone", async () => {
      const lead = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.leads (organization_id, status_id, full_name, email, phone) values ($1, (select id from public.lead_statuses where organization_id = $1 order by position limit 1), 'ליד למחיקה', 'lead-gone@example.com', '052-7654321') returning id", [org])).id);
      const company = await run(owner, async (q) => (await one<{ id: string }>(q, "insert into public.companies (organization_id, name, tax_id, phone) values ($1, 'חברה למחיקה', '515151512', '03-7654321') returning id", [org])).id);
      const pull = await makePull();
      const job = await claimJobOf(pull);
      await claimOf(job);
      // a lead never matches a document, and the company's details are given apart: every row waits
      const leadMail = doc({}, { name: "ליד במייל", email: "lead-gone@example.com" });
      const leadTel = doc({}, { name: "ליד בטלפון", phone: "+972527654321" });
      const coTax = doc({}, { name: "חברה במספר", tax_id: "515151512" });
      const coTel = doc({}, { name: "חברה בטלפון", phone: "037654321" });
      const nameOnly = doc({}, { name: "חברה למחיקה" });
      await asAdmin((q) => q("insert into public.companies (organization_id, name, phone, tax_id) values ($1, 'כפיל חברה', '03-7654321', '515151512')", [org]));
      await record(job, { ok: true, documents: [leadMail, leadTel, coTax, coTel, nameOnly], next_cursor: null });
      await finish(job);
      for (const d of [leadMail, leadTel, coTax, coTel, nameOnly]) expect((await inboxRow(d.provider_document_id))?.status, d.customer.name as string).toBe("open");
      // the normalized phone is kept by the server, at insert
      expect(await asAdmin((q) => one<{ p: string }>(q, "select customer_phone_e164 as p from public.invoice_document_inbox where provider_document_id = $1", [coTel.provider_document_id]))).toEqual({ p: "+97237654321" });
      await asAdmin((q) => q("delete from public.leads where id = $1", [lead]));
      expect(await inboxRow(leadMail.provider_document_id)).toMatchObject({ status: "open", customer_name: null, customer_email: null });
      expect(await inboxRow(leadTel.provider_document_id)).toMatchObject({ status: "open", customer_name: null });
      expect(await inboxRow(coTel.provider_document_id)).toMatchObject({ customer_name: "חברה בטלפון" });
      await asAdmin((q) => q("delete from public.companies where id = $1", [company]));
      expect(await inboxRow(coTel.provider_document_id)).toMatchObject({ status: "open", customer_name: null });
      expect(await inboxRow(coTax.provider_document_id)).toMatchObject({ status: "open", customer_name: null });
      // a name only stays until a person handles it (accepted)
      expect(await inboxRow(nameOnly.provider_document_id)).toMatchObject({ status: "open", customer_name: "חברה למחיקה" });
      const cleared = await asAdmin((q) => one<Record<string, unknown>>(q, "select customer_tax_id, customer_email, customer_phone, customer_phone_e164 from public.invoice_document_inbox where provider_document_id = $1", [leadTel.provider_document_id]));
      expect(cleared).toEqual({ customer_tax_id: null, customer_email: null, customer_phone: null, customer_phone_e164: null });
    });

    it("review item 6: assigning a row an import kept carries its mark and runs no automation", async () => {
      const pull = await makePull("import");
      const job = await claimJobOf(pull);
      await claimOf(job);
      const d = doc({}, { name: "מהעבר" });
      expect(await record(job, { ok: true, documents: [d], next_cursor: null })).toMatchObject({ to_assign: 1 });
      await finish(job);
      const id = String((await inboxRow(d.provider_document_id))!.id);
      await run(recorder, (q) => q("select public.invoice_document_assign($1, $2, $3)", [org, id, byRef]));
      expect(await recordedOn(d.provider_document_id)).toMatchObject({ contact_id: byRef, created_by: recorder.id, imported: true });
      const events = await asAdmin(async (q) =>
        (await q<{ origin: string | null }>("select payload ->> 'origin' as origin from public.outbox_events where organization_id = $1 and event_type = 'document_recorded' and payload ->> 'document_id' = (select id::text from public.accounting_documents where provider_document_id = $2)", [org, d.provider_document_id])).rows,
      );
      expect(events.length).toBeGreaterThan(0);
      expect(events.every((e) => e.origin === "automation")).toBe(true);
      // a periodic pull's row assigned: no mark, an ordinary document
      const p2 = await makePull();
      const j2 = await claimJobOf(p2);
      await claimOf(j2);
      const d2 = doc({}, { name: "של היום" });
      await record(j2, { ok: true, documents: [d2], next_cursor: null });
      await finish(j2);
      const id2 = String((await inboxRow(d2.provider_document_id))!.id);
      await run(recorder, (q) => q("select public.invoice_document_assign($1, $2, $3)", [org, id2, byRef]));
      expect(await recordedOn(d2.provider_document_id)).toMatchObject({ imported: false });
      const events2 = await asAdmin(async (q) =>
        (await q<{ origin: string | null }>("select payload ->> 'origin' as origin from public.outbox_events where organization_id = $1 and event_type = 'document_recorded' and payload ->> 'document_id' = (select id::text from public.accounting_documents where provider_document_id = $2)", [org, d2.provider_document_id])).rows,
      );
      expect(events2.some((e) => e.origin !== "automation")).toBe(true);
    });

    it("review item 3: a full list pauses the pull where it is, tells the owners and admins once, and continues once there is room", async () => {
      const pull = await makePull();
      await asAdmin((q) => q("update app.invoice_document_pulls set cursor = 'page-7' where id = $1", [pull]));
      const job = await claimJobOf(pull);
      await claimOf(job);
      // the list holds 2,000 open rows
      await asAdmin((q) =>
        q(`insert into public.invoice_document_inbox (organization_id, provider, provider_document_id, doc_type, number, doc_date, amount_agorot)
           select $1, 'fake', 'fake_fill_' || g, 'receipt', 'FILL-' || g, current_date, 100
             from generate_series(1, 2000 - (select count(*)::int from public.invoice_document_inbox where organization_id = $1 and status = 'open')) g`, [org]),
      );
      const known = doc({ type: "receipt", allocation_number: null, net_agorot: null, vat_agorot: null, rate_bp: null }, { ref: `contact:${byRef}` });
      const waits = doc({}, { name: "לא נכנס" });
      const after = doc({}, { name: "אחריו" });
      expect(await record(job, { ok: true, documents: [known, waits, after], next_cursor: "page-8" })).toMatchObject({ status: "paused", recorded: 1, to_assign: 0 });
      await finish(job);
      // nothing after the document that did not fit was read; the cursor and range stay
      expect(await inboxRow(waits.provider_document_id)).toBeUndefined();
      expect(await inboxRow(after.provider_document_id)).toBeUndefined();
      expect(await pullRow(pull)).toMatchObject({ status: "open", cursor: "page-7", job_id: null, pages: 0 });
      const told = await asAdmin(async (q) => (await q<{ user_id: string }>("select user_id from public.notifications where organization_id = $1 and title = 'קליטת המסמכים מספק החשבוניות עצרה'", [org])).rows);
      expect(told.map((x) => x.user_id).sort()).toEqual([owner.id, admin.id].sort());
      // the queue leaves it while the list is full, and the sweep never ends it as stale
      await asAdmin((q) => q("insert into app.job_kind_seen (kind, last_claimed_at) values ('documents.pull', now()) on conflict (kind) do update set last_claimed_at = now()"));
      await asAdmin((q) => q("update app.invoice_document_pulls set progress_at = now() - interval '7 hours' where id = $1", [pull]));
      await asAdmin((q) => q("select app.invoice_document_pulls_sweep(), app.queue_invoice_document_pulls()"));
      expect(await pullRow(pull)).toMatchObject({ status: "open", job_id: null });
      // delta review: a few rows handled is not room yet (fewer than 1,900 open)
      const freeRows = (n: number) =>
        asAdmin((q) => q("update public.invoice_document_inbox set status = 'dismissed', dismiss_reason = 'בדיקה', resolved_at = now(), details_cleared_at = now() where id in (select id from public.invoice_document_inbox where organization_id = $1 and provider_document_id like 'fake_fill_%' and status = 'open' order by provider_document_id limit $2)", [org, n]));
      await freeRows(50);
      await asAdmin((q) => q("select app.queue_invoice_document_pulls()"));
      expect(await pullRow(pull)).toMatchObject({ status: "open", job_id: null });
      // 1,899 open: the next run continues from the same cursor
      await freeRows(51);
      await asAdmin((q) => q("select app.queue_invoice_document_pulls()"));
      const resumed = await pullRow(pull);
      expect(resumed).toMatchObject({ status: "open", cursor: "page-7" });
      expect(resumed.job_id).not.toBeNull();
      // the list fills again before the page is read: the same pull pauses again and tells no one again
      await asAdmin((q) =>
        q(`insert into public.invoice_document_inbox (organization_id, provider, provider_document_id, doc_type, number, doc_date, amount_agorot)
           select $1, 'fake', 'fake_refill_' || g, 'receipt', 'REFILL-' || g, current_date, 100
             from generate_series(1, 2000 - (select count(*)::int from public.invoice_document_inbox where organization_id = $1 and status = 'open')) g`, [org]),
      );
      const second = await claimJobOf(pull);
      await claimOf(second);
      expect(await record(second, { ok: true, documents: [known, waits, after], next_cursor: null })).toMatchObject({ status: "paused" });
      await finish(second);
      expect(await asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and title = 'קליטת המסמכים מספק החשבוניות עצרה'", [org]))).toBe(2);
      // room again (fewer than 1,900): the page is read in full; each document counts once in fetched and skipped
      await asAdmin((q) => q("update public.invoice_document_inbox set status = 'dismissed', dismiss_reason = 'בדיקה', resolved_at = now(), details_cleared_at = now() where organization_id = $1 and (provider_document_id like 'fake_fill_%' or provider_document_id like 'fake_refill_%') and status = 'open'", [org]));
      await asAdmin((q) => q("select app.queue_invoice_document_pulls()"));
      const again = await claimJobOf(pull);
      expect(await claimOf(again)).toMatchObject({ cursor: "page-7" });
      // delta review: the document this pull recorded before its pause answers `known` on the re-read and counts nowhere again
      expect(await record(again, { ok: true, documents: [known, waits, after], next_cursor: null })).toMatchObject({ status: "done", recorded: 0, to_assign: 2, skipped: 0 });
      await finish(again);
      expect(await pullRow(pull)).toMatchObject({ recorded: 1, to_assign: 2, skipped: 0, fetched: 3, pages: 1 });
      expect(await asAdmin((q) => one<{ p: string | null }>(q, "select paused_at::text as p from app.invoice_document_pulls where id = $1", [pull]))).toEqual({ p: null });
    });

    it("dismissing keeps the row (never taken again) and clears the provider's details", async () => {
      const pull = await makePull();
      const job = await claimJobOf(pull);
      await claimOf(job);
      const d = doc({}, { name: "לא שלנו", phone: "03-1111111" });
      await record(job, { ok: true, documents: [d], next_cursor: null });
      await finish(job);
      const id = String((await inboxRow(d.provider_document_id))!.id);
      expect((await pgError(run(member, (q) => q("select public.invoice_document_dismiss($1, $2, 'לא שלנו')", [org, id])))).code).toBe("42501");
      // owner (475) א: a reason is required, kept on the row and in the audit entry
      expect((await pgError(run(recorder, (q) => q("select public.invoice_document_dismiss($1, $2, '  ')", [org, id])))).hint).toBe("invoice_inbox:reason");
      expect((await pgError(run(recorder, (q) => q("select public.invoice_document_dismiss($1, $2, $3)", [org, id, "x".repeat(501)])))).hint).toBe("invoice_inbox:reason");
      await run(recorder, (q) => q("select public.invoice_document_dismiss($1, $2, 'מסמך של עסק אחר')", [org, id]));
      expect(await inboxRow(d.provider_document_id)).toMatchObject({ status: "dismissed", customer_name: null });
      expect(await asAdmin((q) => one<{ r: string }>(q, "select dismiss_reason as r from public.invoice_document_inbox where id = $1", [id]))).toEqual({ r: "מסמך של עסק אחר" });
      const audit = await asAdmin((q) => one<{ actor_id: string; changes: Record<string, unknown> }>(q, "select actor_id, changes from public.audit_log where action = 'invoice_document_dismiss' and entity_id = $1", [id]));
      expect(audit.actor_id).toBe(recorder.id);
      expect(audit.changes).toMatchObject({ reason: "מסמך של עסק אחר" });
    });
  });

  it("the periodic pull: connected businesses, at most one an hour, only while a worker asks for the kind", async () => {
    await asAdmin((q) => q("update app.job_kind_seen set last_claimed_at = null where kind = 'documents.pull'"));
    expect(await asAdmin(async (q) => (await one<{ n: number }>(q, "select app.queue_invoice_document_pulls() as n")).n)).toBe(0);
    await asAdmin((q) => q("update app.job_kind_seen set last_claimed_at = now() where kind = 'documents.pull'"));
    // the earlier tests made pulls a moment ago: an hour has not passed
    await asAdmin((q) => q("update app.invoice_document_pulls set created_at = now() - interval '2 hours' where organization_id = any($1::uuid[]) and kind = 'pull'", [[org, otherOrg]]));
    await asAdmin((q) => q("select app.queue_invoice_document_pulls()"));
    const made = await asAdmin((q) => count(q, "select 1 from app.invoice_document_pulls where organization_id = any($1::uuid[]) and kind = 'pull' and status = 'open'", [[org, otherOrg]]));
    expect(made).toBe(2);
    // the first periodic pull never reaches back: from yesterday at the earliest (history only through DOC-12's import)
    const first = await asAdmin((q) => one<{ ok: boolean }>(q, "select from_date >= current_date - 2 as ok from app.invoice_document_pulls where organization_id = $1 and kind = 'pull' and status = 'open'", [otherOrg]));
    expect(first.ok).toBe(true);
    await asAdmin((q) => q("select app.queue_invoice_document_pulls()"));
    expect(await asAdmin((q) => count(q, "select 1 from app.invoice_document_pulls where organization_id = any($1::uuid[]) and kind = 'pull' and status = 'open'", [[org, otherOrg]]))).toBe(2);
    // owner (474) ג: an unassigned row's details are kept until it is handled
    const d = `fake_doc_old_${randomUUID().slice(0, 8)}`;
    await asAdmin((q) =>
      q("insert into public.invoice_document_inbox (organization_id, provider, provider_document_id, doc_type, number, doc_date, amount_agorot, customer_name, created_at) values ($1, 'fake', $2, 'receipt', $2, '2026-01-01', 10, 'ישן', now() - interval '91 days')", [org, d]),
    );
    await asAdmin((q) => q("select app.queue_invoice_document_pulls()"));
    expect(await inboxRow(d)).toMatchObject({ status: "open", customer_name: "ישן" });
    // the reminder: at most once every 30 days, with the waiting count
    const reminders = () => asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and entity_type = 'invoice_inbox' and user_id = $2", [org, owner.id]));
    const before = await reminders();
    await asAdmin((q) => q("select app.queue_invoice_document_pulls()"));
    expect(await reminders()).toBe(before);
    await asAdmin((q) => q("update app.invoice_inbox_reminders set sent_at = now() - interval '31 days' where organization_id = $1", [org]));
    await asAdmin((q) => q("select app.queue_invoice_document_pulls()"));
    expect(await reminders()).toBe(before + 1);
    const latest = await asAdmin((q) => one<{ body: string }>(q, "select body from public.notifications where organization_id = $1 and entity_type = 'invoice_inbox' and user_id = $2 order by created_at desc limit 1", [org, owner.id]));
    expect(latest.body).toMatch(/^[0-9]+ מסמכים/);
  });

  it("021377: the periodic pull starts 2 days before the last done pull's last day (a held document is read again)", async () => {
    const saved = await asAdmin((q) => one<{ at: string }>(q, "select connected_at::text as at from public.invoice_provider_settings where organization_id = $1", [org]));
    try {
      await asAdmin(async (q) => {
        await q("update public.invoice_provider_settings set connected_at = now() - interval '60 days' where organization_id = $1", [org]);
        await q("update app.invoice_document_pulls set status = 'failed', error_code = 'test', finished_at = now() where status = 'open' and organization_id = $1", [org]);
        await q("update app.invoice_document_pulls set created_at = now() - interval '2 hours' where organization_id = $1 and kind = 'pull'", [org]);
        await q("update app.job_kind_seen set last_claimed_at = now() where kind = 'documents.pull'");
      });
      const lastTo = (await asAdmin((q) => one<{ d: string }>(q, "select max(to_date)::text as d from app.invoice_document_pulls where organization_id = $1 and kind = 'pull' and provider = 'fake' and status = 'done'", [org]))).d;
      expect(lastTo).not.toBeNull();
      await asAdmin((q) => q("select app.queue_invoice_document_pulls()"));
      const made = await asAdmin((q) => one<{ from_date: string; expected: string }>(q, "select p.from_date::text, ($2::date - 2)::text as expected from app.invoice_document_pulls p where p.organization_id = $1 and p.kind = 'pull' and p.status = 'open'", [org, lastTo]));
      expect(made.from_date).toBe(made.expected);
    } finally {
      await asAdmin((q) => q("update public.invoice_provider_settings set connected_at = $2::timestamptz where organization_id = $1", [org, saved.at]));
    }
  });

  it("pins the reviewed bodies (answer (55))", async () => {
    const rows = await asAdmin(async (q) =>
      (
        await q<{ name: string; md5: string }>(
          `select n.nspname || '.' || p.proname as name, md5(replace(pg_get_functiondef(p.oid), chr(13), '')) as md5
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where (n.nspname, p.proname) in (('public', 'invoice_documents_claim'), ('public', 'invoice_documents_record'), ('public', 'invoice_documents_import_start'), ('public', 'invoice_documents_sync_status'), ('public', 'invoice_document_assign'), ('public', 'invoice_document_dismiss'), ('public', 'accounting_document_imported_clear'), ('public', 'customer_debt_summary'), ('public', 'report_debt_aging'), ('public', 'collection_documents'), ('public', 'report_money_waiting'), ('app', 'invoice_document_take'), ('app', 'invoice_document_awaited'), ('app', 'invoice_ref_customer_exists'), ('app', 'invoice_document_match'), ('app', 'invoice_document_shape'), ('app', 'invoice_document_insert'), ('app', 'invoice_document_pull_refusal'), ('app', 'queue_invoice_document_pulls'), ('app', 'job_payload_ok'), ('app', 'job_kinds'), ('app', 'invoice_document_pull_fail'), ('app', 'invoice_document_pulls_sweep'), ('app', 'invoice_document_lock'), ('app', 'invoice_inbox_reader'), ('app', 'invoice_document_inbox_remind'), ('app', 'contacts_invoice_inbox_clear'), ('app', 'invoice_inbox_phone'), ('app', 'scheduled_debt_overdue'), ('app', 'send_collection_reminders'), ('app', 'send_promise_breaks'), ('app', 'debt_document_sync'), ('app', 'digest_counts'), ('app', 'customer_open_documents'), ('app', 'invoice_document_pull_pause'), ('app', 'invoice_document_invalid_log'), ('app', 'invoice_inbox_clear_details'), ('app', 'leads_invoice_inbox_clear'), ('app', 'companies_invoice_inbox_clear'), ('app', 'document_pay_rows'), ('public', 'customer_ledger'), ('public', 'statement_staff_view'))
            order by 1`,
        )
      ).rows,
    );
    expect(Object.fromEntries(rows.map((r) => [r.name, r.md5]))).toEqual(REVIEWED_MD5);
  });
});

describe("owner (472) ג: an imported document stays out of debt until an owner or admin clears its mark", () => {
  let owner: U;
  let org: string, importedContact: string, handContact: string, importedDoc: string, handDoc: string, auto: string;
  const FEATURES = { documents: true, payments: true, balances: true, collection: true };

  beforeAll(async () => {
    owner = await createUser("quiet-owner");
    org = await createOrg(owner.id, "עסק שקט");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(FEATURES)]));
    // a zone where it is now between 08:00 and 23:59, so the jobs' 08:00 rule passes whenever the test runs
    const zone = await asAdmin(async (q) =>
      (
        await one<{ z: string }>(
          q,
          `select z from unnest(array['Asia/Jerusalem', 'Asia/Tokyo', 'Pacific/Kiritimati', 'America/New_York', 'America/Los_Angeles', 'Europe/London', 'Asia/Kolkata', 'Pacific/Honolulu']) z
            where extract(hour from now() at time zone z) between 8 and 23 limit 1`,
        )
      ).z,
    );
    await asAdmin((q) => q("update public.organizations set timezone = $2 where id = $1", [org, zone]));
    // no rest days, so the collection job's working-day rule passes on any weekday in that zone (as test 267)
    await asAdmin((q) =>
      q(
        `insert into public.org_calendar_settings (organization_id, rest_weekdays, holidays_rest, holiday_eves_rest, rest_occasions)
         values ($1, '{}', false, false, '{}')
         on conflict (organization_id) do update set rest_weekdays = excluded.rest_weekdays, holidays_rest = excluded.holidays_rest,
           holiday_eves_rest = excluded.holiday_eves_rest, rest_occasions = excluded.rest_occasions`,
        [org],
      ),
    );
    [importedContact, handContact] = await asUser(owner.id, async (q) => [
      (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'מיובא', $2) returning id", [org, owner.id])).id,
      (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'ידני', $2) returning id", [org, owner.id])).id,
    ]);
    // a hand-recorded tax invoice and an imported one, both past due; the imported mark is the server's
    handDoc = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.accounting_documents (organization_id, contact_id, doc_type, number, doc_date, amount_agorot) values ($1, $2, 'tax_invoice', 'Q-HAND', current_date - 40, 10000) returning id", [org, handContact])).id,
    );
    importedDoc = await asAdmin(async (q) =>
      (await one<{ id: string }>(q, "insert into public.accounting_documents (organization_id, contact_id, doc_type, number, doc_date, amount_agorot, provider, provider_document_id, imported_at) values ($1, $2, 'tax_invoice', 'Q-PULL', current_date - 40, 10000, 'fake', 'fake_doc_quiet', now()) returning id", [org, importedContact])).id,
    );
    await asAdmin((q) => q("update public.accounting_documents set due_date = (now() at time zone $2)::date - 20 where id = any($1::uuid[])", [[handDoc, importedDoc], zone]));
    auto = await asAdmin(async (q) =>
      (await one<{ id: string }>(q, "insert into public.automations (organization_id, name, entity_type, trigger_type, trigger_config, actions) values ($1, 'חוב', 'contact', 'debt_overdue', '{}', $2) returning id", [org, JSON.stringify([{ type: "notify", to: "owner", title: "חוב" }])])).id,
    );
  });

  it("no debt_overdue run for an imported document, whatever its due date", async () => {
    await asAdmin(async (q) => {
      await q("select set_config('app.date_trigger_hour', '0', true)");
      await q("select app.scheduled_debt_overdue(a, 10) from public.automations a where a.id = $1", [auto]);
    });
    const runs = (record: string) => asAdmin((q) => count(q, "select 1 from public.automation_runs where automation_id = $1 and entity_id = $2", [auto, record]));
    expect(await runs(handContact)).toBeGreaterThan(0);
    expect(await runs(importedContact)).toBe(0);
  });

  it("no collection reminder, task or customer message for an imported document", async () => {
    await asAdmin((q) => q("select app.send_collection_reminders($1::uuid[])", [[org]]));
    const sent = (doc: string) => asAdmin((q) => count(q, "select 1 from app.collection_reminders_sent where document_id = $1", [doc]));
    expect(await sent(handDoc)).toBeGreaterThan(0);
    expect(await sent(importedDoc)).toBe(0);
    expect(await asAdmin((q) => count(q, "select 1 from public.tasks where collection_document_id = $1", [importedDoc]))).toBe(0);
  });

  it("a promise on an imported document is never broken", async () => {
    const promise = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.payment_promises (organization_id, document_id, promised_date) values ($1, $2, (now() at time zone 'Asia/Jerusalem')::date) returning id", [org, importedDoc])).id,
    );
    await asAdmin((q) => q("update public.payment_promises set promised_date = (now() at time zone 'Asia/Jerusalem')::date - 3 where id = $1", [promise]).catch(() => undefined));
    await asAdmin((q) => q("select app.send_promise_breaks()"));
    const judged = await asAdmin((q) => maybe<{ kept: boolean }>(q, "select kept from app.payment_promise_judged where promise_id = $1", [promise]));
    if (judged) expect(judged.kept).toBe(true);
    expect(await asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and (title like '%הבטחה%' or body like '%הבטחה%')", [org]))).toBe(0);
  });

  it("review item 1: the statement, the ledger, the documents' pay state and the customer's page list it, marked, in no total", async () => {
    // the staff statement (= statement_public's selection, test 275 compares the two): listed, marked, never overdue, not counted
    const view = await asUser(owner.id, async (q) => (await one<{ r: { documents: Record<string, unknown>[]; totals: Record<string, number> } }>(q, "select public.statement_staff_view($1, $2, null) as r", [org, importedContact])).r);
    expect(view.documents).toHaveLength(1);
    expect(view.documents[0]).toMatchObject({ number: "Q-PULL", balance_agorot: 10000, overdue_days: 0, imported: true });
    expect(view.totals).toMatchObject({ open_agorot: 0, overdue_agorot: 0 });
    const hand = await asUser(owner.id, async (q) => (await one<{ r: { documents: Record<string, unknown>[]; totals: Record<string, number> } }>(q, "select public.statement_staff_view($1, $2, null) as r", [org, handContact])).r);
    expect(hand.documents[0]).toMatchObject({ imported: false });
    expect(hand.totals.open_agorot).toBe(10000);
    expect(hand.totals.overdue_agorot).toBe(10000);
    // the ledger: the line is listed and marked; no debit, balance or open debt
    const ledger = await asUser(owner.id, async (q) => (await one<{ r: Record<string, unknown> & { lines: Record<string, unknown>[] } }>(q, "select public.customer_ledger($1, $2, null, current_date - 400, current_date) as r", [org, importedContact])).r);
    expect(ledger.lines).toHaveLength(1);
    expect(ledger.lines[0]).toMatchObject({ label: "Q-PULL", imported: true, debit: 0, credit: 0, balance: 0, amount: 10000 });
    expect(ledger).toMatchObject({ closing: 0, open_debt: 0, debit: 0 });
    // DOC-03: its pay state stays, never overdue, no balance; out of the overdue filter and the totals
    const rows = await asUser(owner.id, async (q) => (await one<{ r: { id: string; pay_state: string; balance: number | null }[] }>(q, "select public.documents_pay_rows($1, $2) as r", [org, [importedDoc, handDoc]])).r);
    expect(rows.find((r) => r.id === importedDoc)).toMatchObject({ pay_state: "open", balance: null });
    expect(rows.find((r) => r.id === handDoc)).toMatchObject({ pay_state: "overdue", balance: 10000 });
    const overdue = await asUser(owner.id, async (q) => (await q<{ id: string }>("select id from public.documents_by_pay_state($1, array['overdue'], null, null)", [org])).rows.map((r) => r.id));
    expect(overdue).toContain(handDoc);
    expect(overdue).not.toContain(importedDoc);
    const summary = await asUser(owner.id, async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.documents_pay_summary($1, null, null, null, null, null, null, null, $2) as r", [org, [importedDoc, handDoc]])).r);
    expect(summary).toMatchObject({ count: 2, open: 10000, overdue: 10000 });
    // the customer's document page: no days overdue
    const token = await asUser(owner.id, async (q) => (await one<{ t: string }>(q, "select public.document_link_create($1, $2) as t", [org, importedDoc])).t);
    const page = await asService(async (q) => (await one<{ p: { document: Record<string, unknown> } }>(q, "select public.document_public($1, null) as p", [token])).p);
    expect(page.document).toMatchObject({ pay_state: "unpaid", balance_agorot: 10000, overdue_days: 0 });
  });

  it("delta review: the ledger closes at open_debt: an imported proforma, a payment or an opening credit on an imported document", async () => {
    const contactOf = (name: string) =>
      asUser(owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, $2) returning id", [org, name])).id);
    const docOn = (contact: string, type: string, number: string, amount: number, imported: boolean, days: number, proforma: string | null = null) =>
      asAdmin(async (q) =>
        (
          await one<{ id: string }>(
            q,
            "insert into public.accounting_documents (organization_id, contact_id, doc_type, number, doc_date, amount_agorot, provider, provider_document_id, imported_at, proforma_id) values ($1, $2, $3, $4, current_date - $5::int, $6, 'fake', $7, $8, $9) returning id",
            [org, contact, type, number, days, amount, `fake_ledger_${number}`, imported ? new Date().toISOString() : null, proforma],
          )
        ).id,
      );
    const pay = (contact: string, amount: number) =>
      asUser(owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.payments (organization_id, contact_id, amount_agorot, paid_on, method) values ($1, $2, $3, current_date - 5, 'cash') returning id", [org, contact, amount])).id);
    const allocate = (payment: string, doc: string, amount: number) =>
      asUser(owner.id, (q) => q("insert into public.payment_allocations (organization_id, payment_id, document_id, amount_agorot) values ($1, $2, $3, $4)", [org, payment, doc, amount]));
    type Line = { kind: string; label: string | null; debit: number; credit: number; imported_share: number };
    const ledgerOf = (contact: string) =>
      asUser(owner.id, async (q) => (await one<{ r: { closing: number; open_debt: number; credit_balance: number; lines: Line[] } }>(q, "select public.customer_ledger($1, $2, null, current_date - 400, current_date) as r", [org, contact])).r);

    // P = 1000 imported proforma, I = 1000 hand-recorded invoice billing it, a 1000 payment on the invoice
    const a = await contactOf("פרופורמה מיובאת");
    const pa = await docOn(a, "proforma", "LP-1", 1000, true, 50);
    const ia = await docOn(a, "tax_invoice", "LI-1", 1000, false, 40, pa);
    await allocate(await pay(a, 1000), ia, 1000);
    const la = await ledgerOf(a);
    expect(la.lines.find((l) => l.label === "LI-1")).toMatchObject({ debit: 1000, credit: 0 });
    expect(la.lines.find((l) => l.label === "LP-1")).toMatchObject({ debit: 0, credit: 0 });
    expect(la).toMatchObject({ closing: 0, open_debt: 0 });
    // P = 1500 larger than I = 1000, nothing paid: the invoice's 1000 is the debt
    const b = await contactOf("פרופורמה גדולה");
    const pb = await docOn(b, "proforma", "LP-2", 1500, true, 50);
    await docOn(b, "tax_invoice", "LI-2", 1000, false, 40, pb);
    const lb = await ledgerOf(b);
    expect(lb.lines.find((l) => l.label === "LI-2")).toMatchObject({ debit: 1000, credit: 0 });
    expect(lb.closing).toBe(lb.open_debt);
    expect(lb.open_debt).toBe(1000);

    // a payment allocated to an imported invoice: that part moves nothing, the rest is the customer's credit
    const c = await contactOf("תשלום על מיובא");
    const ic = await docOn(c, "tax_invoice", "LI-3", 700, true, 30);
    const pc = await pay(c, 1000);
    await allocate(pc, ic, 700);
    const lc = await ledgerOf(c);
    expect(lc.lines.find((l) => l.kind === "payment")).toMatchObject({ credit: 300, imported_share: 700 });
    expect(lc).toMatchObject({ open_debt: 0, credit_balance: 300 });
    expect(lc.closing).toBe(lc.open_debt - lc.credit_balance);
    // a payment wholly on an imported invoice: the ledger closes at open_debt
    const e = await contactOf("כולו על מיובא");
    const ie = await docOn(e, "tax_invoice", "LI-5", 400, true, 30);
    await allocate(await pay(e, 400), ie, 400);
    const le = await ledgerOf(e);
    expect(le).toMatchObject({ closing: 0, open_debt: 0, credit_balance: 0 });

    // an opening credit offset onto an imported invoice
    const d = await contactOf("זכות פתיחה");
    const credit = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "select public.opening_balance_set($1, $2, null, -500, current_date - 60) as id", [org, d])).id);
    const id_ = await docOn(d, "tax_invoice", "LI-4", 500, true, 30);
    await asUser(owner.id, (q) => q("insert into public.opening_credit_allocations (organization_id, credit_document_id, document_id, amount_agorot) values ($1, $2, $3, 500)", [org, credit, id_]));
    const ld = await ledgerOf(d);
    const openingLine = ld.lines.find((l) => l.kind === "document" && l.label === null)!;
    expect(openingLine).toMatchObject({ credit: 0, imported_share: 500 });
    expect(ld).toMatchObject({ closing: 0, open_debt: 0, credit_balance: 0 });
  });

  it("delta review: an allocation on a proforma is judged by the invoice that bills it, in both ledger views", async () => {
    const manager = await addMember(org, owner.id, "manager", "quiet-manager");
    const ins = (sql: string, params: unknown[]) => asAdmin(async (q) => (await one<{ id: string }>(q, sql, params)).id);
    const docOn = (contact: string, type: string, number: string, amount: number, imported: boolean, days: number, proforma: string | null = null) =>
      ins(
        "insert into public.accounting_documents (organization_id, contact_id, doc_type, number, doc_date, amount_agorot, provider, provider_document_id, imported_at, proforma_id) values ($1, $2, $3, $4, current_date - $5::int, $6, 'fake', $7, $8, $9) returning id",
        [org, contact, type, number, days, amount, `fake_eff_${number}`, imported ? new Date().toISOString() : null, proforma],
      );
    const pay = (contact: string, amount: number) =>
      asUser(owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.payments (organization_id, contact_id, amount_agorot, paid_on, method) values ($1, $2, $3, current_date - 45, 'cash') returning id", [org, contact, amount])).id);
    const allocate = (payment: string, doc: string, amount: number) =>
      asUser(owner.id, (q) => q("insert into public.payment_allocations (organization_id, payment_id, document_id, amount_agorot) values ($1, $2, $3, $4)", [org, payment, doc, amount]));
    type Line = { kind: string; id: string; debit: number; credit: number; imported_share: number };
    type Full = { partial: false; closing: number; open_debt: number; credit_balance: number; lines: Line[] };
    const ledgerAs = (u: U, contact: string | null, company: string | null) =>
      asUser(u.id, async (q) => (await one<{ r: Full | { partial: true; lines: Line[] } }>(q, "select public.customer_ledger($1, $2, $3, current_date - 400, current_date) as r", [org, contact, company])).r);
    // one customer per case: a company, its contact the manager owns, and a contact the manager cannot read (with a hand
    // invoice of 50), so the manager's view of the company's contact is the partial one
    const customer = async (tag: string) => {
      const company = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.companies (organization_id, name, owner_id) values ($1, $2, $3) returning id", [org, `חברה ${tag}`, manager.id])).id);
      const mine = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, company_id, owner_id) values ($1, $2, $3, $4) returning id", [org, `שלי ${tag}`, company, manager.id])).id);
      const hidden = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, company_id, owner_id) values ($1, $2, $3, $4) returning id", [org, `מוסתר ${tag}`, company, owner.id])).id);
      await docOn(hidden, "tax_invoice", `EH-${tag}`, 50, false, 20);
      return { company, mine };
    };
    const check = async (who: { company: string; mine: string }, caseIds: string[]) => {
      const full = (await ledgerAs(owner, who.mine, null)) as Full;
      expect(full.partial).toBe(false);
      expect(full.closing).toBe(full.open_debt - full.credit_balance);
      const own = full.lines.filter((l) => caseIds.includes(l.id));
      // the case's own lines net to nothing: only the hidden invoice of 50 is left
      expect(own.reduce((sum, l) => sum + l.debit - l.credit, 0)).toBe(0);
      expect(full.closing).toBe(50);
      const partial = await ledgerAs(manager, who.mine, null);
      expect(partial.partial).toBe(true);
      for (const line of own) {
        expect(partial.lines.find((l) => l.id === line.id), line.kind).toMatchObject({ debit: line.debit, credit: line.credit, imported_share: line.imported_share });
      }
      return full;
    };

    await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    try {
      // A: an imported proforma, a payment on it, then a hand-recorded invoice that bills it: the payment counts on the invoice
      const a = await customer("A");
      const pa = await docOn(a.mine, "proforma", "EA-P", 1000, true, 60);
      const xa = await pay(a.mine, 1000);
      await allocate(xa, pa, 1000);
      const ia = await docOn(a.mine, "tax_invoice", "EA-I", 1000, false, 40, pa);
      const la = await check(a, [pa, xa, ia]);
      expect(la.lines.find((l) => l.id === xa)).toMatchObject({ credit: 1000, imported_share: 0 });

      // B: a hand proforma, a payment on it, then an imported invoice that bills it: the payment's part follows the invoice
      const b = await customer("B");
      const pb = await docOn(b.mine, "proforma", "EB-P", 1000, false, 60);
      const xb = await pay(b.mine, 1000);
      await allocate(xb, pb, 1000);
      const ib = await docOn(b.mine, "tax_invoice", "EB-I", 1000, true, 40, pb);
      const lb = await check(b, [pb, xb, ib]);
      expect(lb.lines.find((l) => l.id === xb)).toMatchObject({ credit: 0, imported_share: 1000 });

      // an opening credit of the company offset onto a hand proforma, which an imported invoice then bills
      const c = await customer("C");
      const credit = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "select public.opening_balance_set($1, null, $2, -1000, current_date - 90) as id", [org, c.company])).id);
      const pc = await docOn(c.mine, "proforma", "EC-P", 1000, false, 60);
      await asUser(owner.id, (q) => q("insert into public.opening_credit_allocations (organization_id, credit_document_id, document_id, amount_agorot) values ($1, $2, $3, 1000)", [org, credit, pc]));
      const ic = await docOn(c.mine, "tax_invoice", "EC-I", 1000, true, 40, pc);
      const lc = await check(c, [credit, pc, ic]);
      expect(lc.lines.find((l) => l.id === credit)).toMatchObject({ credit: 0, imported_share: 1000 });
    } finally {
      await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
    }
  });

  it("review item 7: clearing the mark needs the documents key", async () => {
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ ...FEATURES, documents: false })]));
    try {
      expect((await pgError(asUser(owner.id, (q) => q("select public.accounting_document_imported_clear($1, $2)", [org, importedDoc])))).hint).toBe("feature:documents");
    } finally {
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(FEATURES)]));
    }
  });

  it("out of the debt card, the kept totals, aging and the collection screen; an owner or admin brings it in", async () => {
    const debtOf = (contact: string) =>
      asUser(owner.id, async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.customer_debt_summary($1, $2, null) as r", [org, contact])).r);
    const kept = (doc: string) => asAdmin((q) => maybe<{ b: string | null }>(q, "select max(balance_agorot)::text as b from public.debt_document_customers where document_id = $1", [doc]));
    expect(JSON.stringify(await debtOf(importedContact))).not.toContain("10000");
    expect(JSON.stringify(await debtOf(handContact))).toContain("10000");
    expect((await kept(importedDoc))?.b ?? "0").toBe("0");
    const aging = await asUser(owner.id, async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.report_debt_aging($1, null) as r", [org])).r);
    expect(JSON.stringify(aging)).not.toContain("Q-PULL");
    const screen = await asUser(owner.id, async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.collection_documents($1) as r", [org])).r);
    expect(JSON.stringify(screen)).not.toContain(importedDoc);
    expect(JSON.stringify(screen)).toContain(handDoc);
    // a member cannot clear the mark; an owner can, audited, and the debt is counted at once
    const member = await addMember(org, owner.id, "member", "quiet-member");
    expect((await pgError(asUser(member.id, (q) => q("select public.accounting_document_imported_clear($1, $2)", [org, importedDoc])))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("update public.accounting_documents set imported_at = null where id = $1", [importedDoc])))).code).toBe("42501");
    await asUser(owner.id, (q) => q("select public.accounting_document_imported_clear($1, $2)", [org, importedDoc]));
    expect(JSON.stringify(await debtOf(importedContact))).toContain("10000");
    expect((await kept(importedDoc))?.b).toBe("10000");
    const audit = await asAdmin((q) => one<{ actor_id: string; changes: Record<string, unknown> }>(q, "select actor_id, changes from public.audit_log where entity_type = 'accounting_documents' and entity_id = $1 and action = 'update' order by created_at desc limit 1", [importedDoc]));
    expect(audit.actor_id).toBe(owner.id);
    expect(JSON.stringify(audit.changes)).toContain("imported_at");
    expect((await pgError(asUser(owner.id, (q) => q("select public.accounting_document_imported_clear($1, $2)", [org, importedDoc])))).hint).toBe("document:not_imported");
  });
});

describe("owner (473) ג: a company merge takes the duplicate company's documents and its debt to the kept company", () => {
  it("documents of every type, the kept debt rows and totals and a contact's credit follow the kept company", async () => {
    const owner = await createUser("merge-owner");
    const org = await createOrg(owner.id, "עסק מיזוג");
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ documents: true, payments: true, balances: true, collection: true })]),
    );
    const [kept, dup] = await asUser(owner.id, async (q) => [
      (await one<{ id: string }>(q, "insert into public.companies (organization_id, name) values ($1, 'חברה נשארת') returning id", [org])).id,
      (await one<{ id: string }>(q, "insert into public.companies (organization_id, name) values ($1, 'חברה כפולה') returning id", [org])).id,
    ]);
    // documents a pull recorded on the duplicate company: a tax invoice (a debt), a receipt and a credit invoice
    const docs = await asAdmin(async (q) => {
      const ids: string[] = [];
      for (const [type, number, amount] of [
        ["tax_invoice", "M-1", 12000],
        ["receipt", "M-2", 3000],
        ["proforma", "M-3", 5000],
      ] as const) {
        ids.push(
          (
            await one<{ id: string }>(
              q,
              "insert into public.accounting_documents (organization_id, company_id, doc_type, number, doc_date, amount_agorot, provider, provider_document_id) values ($1, $2, $3, $4, current_date - 10, $5, 'fake', $6) returning id",
              [org, dup, type, number, amount, `fake_merge_${number}`],
            )
          ).id,
        );
      }
      return ids;
    });
    // a contact of the duplicate company with a payment that is credit (nothing allocated)
    const worker = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, company_id) values ($1, 'עובד', $2) returning id", [org, dup])).id,
    );
    const payment = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.payments (organization_id, contact_id, amount_agorot, paid_on, method) values ($1, $2, 700, current_date, 'cash') returning id", [org, worker])).id,
    );
    const debtRows = (company: string) =>
      asAdmin(async (q) => (await q<{ document_id: string; balance_agorot: string }>("select document_id, balance_agorot::text from public.debt_document_customers where company_id = $1 and balance_agorot > 0", [company])).rows);
    const total = (company: string) =>
      asAdmin((q) => maybe<{ open: string }>(q, "select open_agorot::text as open from public.customer_debt_totals where company_id = $1 and contact_id is null", [company]));
    const credit = (company: string) =>
      asAdmin((q) => maybe<{ c: string }>(q, "select credit_agorot::text as c from public.payment_credit_companies where company_id = $1 and payment_id = $2", [company, payment]));
    expect((await debtRows(dup)).map((r) => r.document_id).sort()).toEqual([docs[0], docs[2]].sort());
    expect((await total(dup))?.open).toBe("17000");
    expect((await credit(dup))?.c).toBe("700");

    await asUser(owner.id, (q) => q("select public.merge_records($1, 'company', $2, $3, '{}'::jsonb)", [org, kept, dup]));

    const moved = await asAdmin(async (q) => (await q<{ id: string; company_id: string; number: string; amount_agorot: string }>("select id, company_id, number, amount_agorot::text from public.accounting_documents where id = any($1::uuid[]) order by number", [docs])).rows);
    expect(moved.map((d) => d.company_id)).toEqual([kept, kept, kept]);
    // the facts are untouched
    expect(moved.map((d) => [d.number, d.amount_agorot])).toEqual([
      ["M-1", "12000"],
      ["M-2", "3000"],
      ["M-3", "5000"],
    ]);
    expect((await debtRows(kept)).map((r) => r.document_id).sort()).toEqual([docs[0], docs[2]].sort());
    expect(await debtRows(dup)).toEqual([]);
    expect((await total(kept))?.open).toBe("17000");
    expect((await total(dup))?.open ?? "0").toBe("0");
    expect((await credit(kept))?.c).toBe("700");
    expect((await credit(dup))?.c ?? "0").toBe("0");
    // the kept company's card counts them
    const card = await asUser(owner.id, async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.customer_debt_summary($1, null, $2) as r", [org, kept])).r);
    expect(JSON.stringify(card)).toContain("17000");
  });
});

describe("delta review: the history import ends the day before the connection; the first periodic pull starts on it", () => {
  it("no pull ran for 3 days after connecting: nothing dated on or after the connection's day is marked, and the first pull starts there", async () => {
    const owner = await createUser("late-owner");
    const org = await createOrg(owner.id, "עסק מאוחר");
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = '{\"documents\": true}' where organization_id = $1", [org]));
    await asAdmin((q) => q("update public.organizations set timezone = 'Asia/Jerusalem' where id = $1", [org]));
    await asUser(owner.id, (q) => q("select public.invoice_provider_connect($1, 'fake')", [org]));
    await asAdmin((q) => q("update public.invoice_provider_settings set connected_at = now() - interval '3 days' where organization_id = $1", [org]));
    const connectedDay = await asAdmin(async (q) =>
      (await one<{ d: string }>(q, "select ((s.connected_at at time zone 'Asia/Jerusalem')::date)::text as d from public.invoice_provider_settings s where s.organization_id = $1", [org])).d,
    );
    const contact = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name) values ($1, 'לקוח') returning id", [org])).id);
    const pull = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "select public.invoice_documents_import_start($1, 12) as id", [org])).id);
    const row = await asAdmin((q) => one<{ to_date: string; job_id: string }>(q, "select to_date::text, job_id from app.invoice_document_pulls where id = $1", [pull]));
    expect(row.to_date).toBe(await asAdmin(async (q) => (await one<{ d: string }>(q, "select ($1::date - 1)::text as d", [connectedDay])).d));
    // the import's job, claimed and recorded like the worker does
    const rows = await asService(async (q) => (await one<{ r: { id: string; lease: string }[] }>(q, "select public.claim_jobs(array['documents.import'], 100) as r")).r);
    const job = rows.find((j) => j.id === row.job_id)!;
    for (const other of rows.filter((x) => x.id !== row.job_id)) await asService((q) => q("select public.finish_job($1, $2, false, null, false, false)", [other.id, other.lease]));
    await asService((q) => q("select public.invoice_documents_claim($1, $2)", [job.id, job.lease]));
    const mk = (date: string) => ({
      provider_document_id: `fake_late_${randomUUID().slice(0, 8)}`, type: "receipt", number: `L-${randomUUID().slice(0, 6)}`, date, total_agorot: 500,
      net_agorot: null, vat_agorot: null, rate_bp: null, allocation_number: null, request_ref: null,
      customer: { ref: `contact:${contact}`, provider_customer_id: null, name: null, tax_id: null, email: null, phone: null },
    });
    const before = mk(row.to_date);
    const onDay = mk(connectedDay);
    const after = await asAdmin(async (q) => (await one<{ d: string }>(q, "select ($1::date + 2)::text as d", [connectedDay])).d);
    const later = mk(after);
    await asService((q) => q("select public.invoice_documents_record($1, $2, $3)", [job.id, job.lease, JSON.stringify({ ok: true, documents: [before, onDay, later], next_cursor: null })]));
    await asService((q) => q("select public.finish_job($1, $2, true)", [job.id, job.lease]));
    const marks = await asAdmin(async (q) =>
      Object.fromEntries((await q<{ d: string; m: boolean }>("select doc_date::text as d, imported_at is not null as m from public.accounting_documents where organization_id = $1", [org])).rows.map((r) => [r.d, r.m])),
    );
    expect(marks).toEqual({ [row.to_date]: true, [connectedDay]: false, [after]: false });
    // the first periodic pull of the connection: from the connection's day, not yesterday
    await asAdmin((q) => q("insert into app.job_kind_seen (kind, last_claimed_at) values ('documents.pull', now()) on conflict (kind) do update set last_claimed_at = now()"));
    await asAdmin((q) => q("select app.queue_invoice_document_pulls()"));
    const first = await asAdmin((q) => one<{ from_date: string }>(q, "select from_date::text from app.invoice_document_pulls where organization_id = $1 and kind = 'pull'", [org]));
    expect(first.from_date).toBe(connectedDay);
  });
});

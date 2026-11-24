import { randomBytes, randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asService, asUser, closePool, createOrg, createUser, defaultPipeline, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };

// DOC-06 (owner, 23 November 2026; migrations invoice_provider_morning, invoice_issue_payments): Morning, a per-business
// invoice provider. The key is stored as an INT-02 envelope only, by owners and admins of a writable business with
// `documents`, while the owner's switch `invoice_provider_morning` is on (479 ב); a VERIFIED live account of an open business
// blocks other businesses (review L1); another account is refused while requests are open (L2); connect tries are counted
// (M3); "בדיקת חיבור" (481 ב); a receipt's payments (478 ב); the provider's rounding (480 ג).

// a change to any of these needs a fresh independent review (the key's path, the binding, the receipt's payments, the test)
const REVIEWED_MD5: Record<string, string> = {
  // delta review M-c: the payments' locks and what a payment already backs
  // delta review: an issued request backs its payments only while its document is active (was c299f834…)
  "app.invoice_payment_backed": "c5cf9170e052860bff81ba2a0ae25565",
  "app.invoice_payment_locks": "d84133fd1ea7ab291c6b1bdb2257aa64",
  "app.invoice_document_pulls_verify": "ca5af5839e77278d1a6ea492beddb2dd",
  "app.invoice_issue_payment_ids": "342fe63a6f44307d6016a2f0ff4097c1",
  "app.invoice_issue_payments_cover": "867e1fc9c1dbf10e17e38c1c9abf150e",
  // owner (502), _cheque_account.sql: 021360's body plus the cheque's account number (was 1801949efc272073d843851705c14a89)
  "app.invoice_issue_payments_of": "083ad2891520139155ce8bb6f4ed5c3b",
  "app.invoice_issue_requests_verify": "18c701df162d10f57c4c9ae006f9f468",
  "app.invoice_provider_credentials": "49f63e0d7894cc1cec2002b789fcbd2b",
  "app.invoice_provider_holder_open": "4e8f924312c8fb1df99b2af0a5092dd7",
  "app.invoice_provider_mark_verified": "10d29faef0c580885bfd9ca80878da73",
  "app.invoice_provider_secrets_clear": "05a2046e4fcfb6bd201713f82eb9f5a0",
  "app.invoice_rounding_notice": "6a583dfda17301f491f5e2024be416b6",
  "public.accounting_document_rounding_clear": "dbaa69296aa54c7b74b4671a3f10e3ce",
  "public.invoice_provider_connect_try": "5f73c1f26c2d80fbbfe9c9c34edc3100",
  "public.invoice_provider_offered": "1ad7be992164e5fef5a45e7f2face4dc",
  "public.invoice_provider_secret_set": "ac8c43d3d5c3bab48811ca7987f5c5c3",
  "public.invoice_provider_test_claim": "d8506f5c1a2afb6caf594debf379b60a",
  "public.invoice_provider_test_finish": "97e5b08bc581ea5275598efd353de8d1",
};

const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
const b64 = (n: number) => randomBytes(n).toString("base64url").slice(0, n);
// the INT-02 envelope's shape (crypto.ts); the database checks the shape only
const envelope = () => `ps1.1.${b64(16)}.${b64(40)}.${b64(22)}`;
const ref = () => randomBytes(32).toString("hex");
const setting = (key: string, value: string) =>
  asAdmin((q) => q("insert into app.settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value", [key, value]));

describe("DOC-06: Morning, per business", () => {
  let owner: U, admin: U, manager: U, member: U, viewer: U, outsider: U, third: U;
  let org: string, otherOrg: string, thirdOrg: string, bareOrg: string;
  let deal: string, contact: string, otherContact: string;
  let fakeBefore = "";
  const run = <T>(u: U, fn: (q: Query) => Promise<T>) => asUser(u.id, fn);
  const setKey = (u: U, orgId: string, env: string, account: string, provider = "morning", version = 1, environment = "sandbox") =>
    run(u, (q) => q("select public.invoice_provider_secret_set($1, $2, $3, $4, $5, $6)", [orgId, provider, env, version, account, environment]));
  const stored = (orgId: string) =>
    asAdmin((q) =>
      one<{ provider: string; envelope: string | null; key_version: number | null; account_ref: string; verified_at: string | null; last_error_code: string | null; environment: string }>(
        q,
        "select provider, envelope, key_version, account_ref, verified_at, last_error_code, environment from app.invoice_provider_secrets where organization_id = $1",
        [orgId],
      ),
    );
  const settings = (orgId: string) =>
    asAdmin((q) => one<{ provider: string; status: string; last_check_ok: boolean }>(q, "select provider, status, last_check_ok from public.invoice_provider_settings where organization_id = $1", [orgId]));
  const lines = [{ description: "ייעוץ", quantity: 1, unit_price_agorot: 10000, discount_agorot: 0, vat_exempt: false }];
  const begin = (u: U, d: Record<string, unknown>, source: [string, string] = ["deal", deal]) =>
    run(u, async (q) =>
      (await one<{ r: Record<string, unknown> }>(q, "select public.invoice_issue_begin($1, $2, $3, $4, $5) as r", [org, randomUUID(), source[0], source[1], JSON.stringify({ prices_include_vat: false, lines, ...d })])).r,
    );
  type Job = { id: string; lease: string };
  const claimJob = async (request: string): Promise<Job> => {
    const jobId = (await asAdmin((q) => one<{ j: string }>(q, "select job_id as j from app.invoice_issue_requests where id = $1", [request]))).j;
    const rows = await asService(async (q) => (await one<{ r: Job[] }>(q, "select public.claim_jobs(array['invoice.issue'], 100) as r")).r);
    for (const other of rows.filter((x) => x.id !== jobId)) {
      await asService((q) => q("select public.finish_job($1, $2, false, null, false, false)", [other.id, other.lease]));
    }
    const job = rows.find((x) => x.id === jobId);
    if (!job) throw new Error("the request's job was not claimed");
    return job;
  };
  const claimOf = (job: Job) =>
    asService(async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.invoice_issue_claim($1, $2) as r", [job.id, job.lease])).r);
  const record = (job: Job, answer: Record<string, unknown>) =>
    asService(async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.invoice_issue_record($1, $2, $3) as r", [job.id, job.lease, JSON.stringify(answer)])).r);
  const finishJob = (job: Job) => asService((q) => q("select public.finish_job($1, $2, true)", [job.id, job.lease]));
  const closeRequests = () =>
    asAdmin(async (q) => {
      await q("update app.invoice_issue_requests set status = 'unrecorded', error_code = 'checked', finished_at = now() where organization_id = $1 and status in ('pending', 'stale', 'unrecorded')", [org]);
      await q("update app.jobs set status = 'done', lease_id = null, locked_until = null, finished_at = now() where kind = 'invoice.issue' and status in ('queued', 'running', 'failed')");
    });
  const payment = (u: U, amount: number, method = "cash", contactId = contact) =>
    run(u, async (q) => (await one<{ id: string }>(q, "insert into public.payments (organization_id, contact_id, amount_agorot, method) values ($1, $2, $3, $4) returning id", [org, contactId, amount, method])).id);

  beforeAll(async () => {
    owner = await createUser("mor-owner");
    org = await createOrg(owner.id, "עסק מורנינג");
    admin = await addMember(org, owner.id, "admin", "mor-admin");
    manager = await addMember(org, owner.id, "manager", "mor-manager");
    member = await addMember(org, owner.id, "member", "mor-member");
    viewer = await addMember(org, owner.id, "viewer", "mor-viewer");
    outsider = await createUser("mor-outsider");
    otherOrg = await createOrg(outsider.id, "עסק אחר");
    third = await createUser("mor-third");
    thirdOrg = await createOrg(third.id, "עסק שלישי");
    bareOrg = await createOrg(owner.id, "עסק בלי מסמכים");
    await asAdmin((q) =>
      q(
        "update public.subscriptions set feature_overrides = '{\"documents\": true, \"payments\": true}' where organization_id = any($1::uuid[])",
        [[org, otherOrg, thirdOrg]],
      ),
    );
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = '{\"documents\": false}' where organization_id = $1", [bareOrg]));
    await asAdmin((q) =>
      q("insert into app.invoice_issue_caps (organization_id, daily_cap, hourly_cap) values ($1, 10000, 10000) on conflict (organization_id) do nothing", [org]),
    );
    await run(owner, (q) => q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed')", [org]));
    const pipe = await defaultPipeline(org);
    [contact, otherContact] = await run(owner, async (q) => [
      (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'דנה', $2) returning id", [org, owner.id])).id,
      (await one<{ id: string }>(q, "insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'רון', $2) returning id", [org, owner.id])).id,
    ]);
    deal = await run(owner, async (q) =>
      (
        await one<{ id: string }>(
          q,
          "insert into public.deals (organization_id, name, pipeline_id, stage_id, contact_id, owner_id) values ($1, 'עסקה', $2, $3, $4, $5) returning id",
          [org, pipe.pipelineId, pipe.stages.find((s) => s.kind === "open")!.id, contact, owner.id],
        )
      ).id,
    );
    fakeBefore = (await asAdmin((q) => one<{ value: string }>(q, "select value from app.settings where key = 'invoice_provider_fake'")))?.value ?? "";
  });

  afterAll(async () => {
    await setting("invoice_provider_morning", "");
    await setting("invoice_provider_fake", fakeBefore);
  });

  it("479 ב: nothing goes while the owner's switch is off", async () => {
    await setting("invoice_provider_morning", "");
    expect(await asAdmin(async (q) => (await one<{ u: boolean }>(q, "select app.invoice_provider_usable('morning') as u")).u)).toBe(false);
    expect(await run(member, async (q) => (await one<{ o: boolean }>(q, "select public.invoice_provider_offered('morning') as o")).o)).toBe(false);
    expect(await pgError(setKey(owner, org, envelope(), ref()))).toMatchObject({ code: "P0001", hint: "invoice:provider" });
    await setting("invoice_provider_morning", "on");
    expect(await run(member, async (q) => (await one<{ o: boolean }>(q, "select public.invoice_provider_offered('morning') as o")).o)).toBe(true);
  });

  it("only owners and admins of a writable business with documents store a key, sandbox only, and only an envelope", async () => {
    for (const u of [manager, member, viewer, outsider]) {
      expect((await pgError(setKey(u, org, envelope(), ref()))).code, u.email).toBe("42501");
    }
    expect(await pgError(setKey(owner, bareOrg, envelope(), ref()))).toMatchObject({ code: "P0001", hint: "feature:documents" });
    expect(await pgError(setKey(owner, org, "plain-secret", ref()))).toMatchObject({ code: "22023", hint: "integration:secret_format" });
    expect(await pgError(setKey(owner, org, envelope(), ref(), "morning", 2))).toMatchObject({ code: "22023", hint: "integration:secret_format" });
    expect((await pgError(setKey(owner, org, envelope(), "not-a-ref"))).code).toBe("22023");
    expect(await pgError(setKey(owner, org, envelope(), ref(), "fake"))).toMatchObject({ code: "P0001", hint: "invoice:provider" });
    // production stays refused (review M2)
    expect(await pgError(setKey(owner, org, envelope(), ref(), "morning", 1, "production"))).toMatchObject({ code: "P0001", hint: "invoice:provider" });
    expect(await stored(org)).toBeUndefined();
  });

  it("M3: connect tries are counted, 5 per person and per business in 10 minutes", async () => {
    expect((await pgError(run(member, (q) => q("select public.invoice_provider_connect_try($1)", [org])))).code).toBe("42501");
    for (let i = 0; i < 5; i += 1) await run(admin, (q) => q("select public.invoice_provider_connect_try($1)", [org]));
    expect(await pgError(run(admin, (q) => q("select public.invoice_provider_connect_try($1)", [org])))).toMatchObject({ code: "P0001", hint: "invoice:connect_rate" });
    // the business's own count holds another person too
    expect(await pgError(run(owner, (q) => q("select public.invoice_provider_connect_try($1)", [org])))).toMatchObject({ hint: "invoice:connect_rate" });
    // a window that ended starts again
    await asAdmin((q) => q("update app.invoice_provider_connect_tries set window_start = now() - interval '11 minutes'"));
    await run(owner, (q) => q("select public.invoice_provider_connect_try($1)", [org]));
    expect((await pgError(run(owner, (q) => q("select * from app.invoice_provider_connect_tries")))).code).toBe("42501");
  });

  it("stores the envelope, connects the business, and keeps the key out of the API and the audit log", async () => {
    const env = envelope();
    const account = ref();
    await setKey(admin, org, env, account);
    expect(await stored(org)).toMatchObject({ provider: "morning", envelope: env, key_version: 1, account_ref: account, verified_at: null, environment: "sandbox" });
    expect(await settings(org)).toMatchObject({ provider: "morning", status: "connected", last_check_ok: true });
    expect((await pgError(run(owner, (q) => q("select * from app.invoice_provider_secrets")))).code).toBe("42501");
    const leaked = await asAdmin((q) => one<{ n: string }>(q, "select count(*)::text as n from public.audit_log where organization_id = $1 and changes::text like $2", [org, `%${env.slice(10, 40)}%`]));
    expect(leaked.n).toBe("0");
  });

  it("L1: an unverified key blocks nobody; the first business proven by the worker ends the others; then it blocks", async () => {
    const account = (await stored(org)).account_ref;
    // not verified yet: another business may connect the same account
    await setKey(outsider, otherOrg, envelope(), account);
    // a successful call of the worker for `org` (a request recorded issued) proves it
    const begun = await begin(owner, { doc_type: "proforma" });
    const job = await claimJob(begun.request_id as string);
    await claimOf(job);
    expect(await record(job, { ok: true, provider_document_id: `m_${randomUUID()}`, number: "5001", allocation: { status: "not_needed" } })).toMatchObject({ status: "issued" });
    await finishJob(job);
    expect((await stored(org)).verified_at).not.toBeNull();
    // the other business's unverified key on the same account ended
    expect((await stored(otherOrg)).envelope).toBeNull();
    // now it blocks
    expect(await pgError(setKey(outsider, otherOrg, envelope(), account))).toMatchObject({ code: "P0001", hint: "invoice:account_taken" });
    // a suspended holder never blocks
    await asAdmin((q) => q("update public.organizations set status = 'suspended' where id = $1", [org]));
    await setKey(third, thirdOrg, envelope(), account);
    await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
    await run(third, (q) => q("select public.invoice_provider_disconnect($1)", [thirdOrg]));
  });

  it("the worker's claim answers the business's envelope, account ref, environment and a receipt's payments", async () => {
    const before = await stored(org);
    const paid = await run(owner, async (q) =>
      (
        await one<{ id: string }>(
          q,
          `insert into public.payments (organization_id, contact_id, amount_agorot, method, cheque_number, cheque_bank, cheque_branch, cheque_due_date, cheque_status)
           values ($1, $2, 20000, 'cheque', '777', '12', '600', current_date + 30, 'in_hand') returning id`,
          [org, contact],
        )
      ).id,
    );
    const begun = await begin(owner, { doc_type: "tax_invoice_receipt", payment_ids: [paid] });
    expect(begun.request).toMatchObject({ payment_ids: [paid], payment_uses: { [paid]: 11800 } });
    const job = await claimJob(begun.request_id as string);
    const claim = await claimOf(job);
    expect(claim).toMatchObject({
      provider: "morning",
      credentials: { organization_id: org, envelope: before.envelope, account_ref: before.account_ref, environment: "sandbox" },
      // the receipt takes what it needs of the payment (its use), not the whole payment
      payments: [{ payment_id: paid, method: "cheque", amount_agorot: 11800, cheque_number: "777", cheque_bank: "12", cheque_branch: "600" }],
    });
    await asService((q) => q("select public.finish_job($1, $2, false, null, false, false)", [job.id, job.lease]));
    expect((await pgError(run(owner, (q) => q("select public.invoice_issue_claim($1, $2)", [job.id, job.lease])))).code).toBe("42501");
    await closeRequests();
  });

  it("478 ב: a receipt names payments of the same customer that cover it; Morning needs them", async () => {
    expect(await pgError(begin(owner, { doc_type: "receipt" }))).toMatchObject({ code: "P0001", hint: "invoice:payment_required" });
    const small = await payment(owner, 100);
    expect(await pgError(begin(owner, { doc_type: "receipt", payment_ids: [small] }))).toMatchObject({ hint: "invoice:payment_amount" });
    const others = await payment(owner, 50000, "cash", otherContact);
    expect(await pgError(begin(owner, { doc_type: "receipt", payment_ids: [others] }))).toMatchObject({ hint: "invoice:payment" });
    expect(await pgError(begin(owner, { doc_type: "tax_invoice", payment_ids: [small] }))).toMatchObject({ hint: "invoice:payment" });
    expect(await pgError(begin(owner, { doc_type: "receipt", payment_ids: ["nope"] }))).toMatchObject({ hint: "invoice:payment" });
    // a payment cancelled after begin: the claim refuses the request
    const big = await payment(owner, 50000, "transfer");
    const begun = await begin(owner, { doc_type: "receipt", payment_ids: [big] });
    await run(owner, (q) => q("update public.payments set status = 'cancelled', cancel_reason = 'טעות' where id = $1", [big]));
    const job = await claimJob(begun.request_id as string);
    expect(await claimOf(job)).toEqual({ refused: "invoice:payment_changed" });
    await finishJob(job);
    await closeRequests();
  });

  it("M-c: a payment backs receipts only up to its amount; a failed request frees what it took", async () => {
    // a receipt of these lines is 10,000 (no VAT on a receipt). Each request is parked as stale (it still backs its payments)
    // so the next begin is not the same person's reload of a pending one (rule 5)
    const park = (id: unknown) => asAdmin((q) => q("update app.invoice_issue_requests set status = 'stale', error_code = 'stale' where id = $1", [id]));
    const whole = await payment(owner, 10000);
    const first = await begin(owner, { doc_type: "receipt", payment_ids: [whole] });
    await park(first.request_id);
    expect(await pgError(begin(owner, { doc_type: "receipt", payment_ids: [whole] }))).toMatchObject({ code: "P0001", hint: "invoice:payment_used" });
    // partial: 15,000 backs one receipt and half of another
    const bigger = await payment(owner, 15000);
    const second = await begin(owner, { doc_type: "receipt", payment_ids: [bigger] });
    expect(second.request).toMatchObject({ payment_uses: { [bigger]: 10000 } });
    await park(second.request_id);
    expect(await pgError(begin(owner, { doc_type: "receipt", payment_ids: [bigger] }))).toMatchObject({ hint: "invoice:payment_used" });
    const rest = await payment(owner, 5000);
    const third = await begin(owner, { doc_type: "receipt", payment_ids: [bigger, rest] });
    expect(third.request).toMatchObject({ payment_uses: { [bigger]: 5000, [rest]: 5000 } });
    await park(third.request_id);
    // a failed one frees it (an issued one holds it while its document is active: the next test)
    await asAdmin((q) => q("update app.invoice_issue_requests set status = 'failed', error_code = 'x' where id = $1", [first.request_id]));
    const again = await begin(owner, { doc_type: "receipt", payment_ids: [whole] });
    expect(again.request).toMatchObject({ payment_uses: { [whole]: 10000 } });
    // the claim judges it again: another request took the payment meanwhile = invoice:payment_changed
    await asAdmin((q) =>
      q("update app.invoice_issue_requests set payload = jsonb_set(payload, '{payment_uses}', jsonb_build_object($2::text, 10000)) where id = $1", [first.request_id, whole]),
    );
    await asAdmin((q) => q("update app.invoice_issue_requests set status = 'pending', error_code = null where id = $1", [first.request_id]));
    const job = await claimJob(again.request_id as string);
    expect(await claimOf(job)).toEqual({ refused: "invoice:payment_changed" });
    await finishJob(job);
    await asAdmin((q) => q("update app.invoice_issue_requests set status = 'failed', error_code = 'x' where id = any($1::uuid[])", [[first.request_id, second.request_id, third.request_id]]));
    await closeRequests();
  });

  it("delta review: a cancelled receipt frees its payments; a receipt's request is closed as checked by owners and admins only", async () => {
    const paid = await payment(owner, 10000);
    const begun = await begin(owner, { doc_type: "receipt", payment_ids: [paid] });
    const job = await claimJob(begun.request_id as string);
    await claimOf(job);
    const done = await record(job, { ok: true, provider_document_id: `m_${randomUUID()}`, number: "8001", allocation: { status: "not_needed" } });
    await finishJob(job);
    expect(done).toMatchObject({ status: "issued" });
    // the issued receipt holds the payment
    expect(await pgError(begin(owner, { doc_type: "receipt", payment_ids: [paid] }))).toMatchObject({ hint: "invoice:payment_used" });
    // cancelled: a replacement may be issued
    await run(owner, (q) => q("update public.accounting_documents set status = 'cancelled', cancel_reason = 'הופק בטעות' where organization_id = $1 and id = $2", [org, done.document_id]));
    const replacement = await begin(owner, { doc_type: "receipt", payment_ids: [paid] });
    expect(replacement.request).toMatchObject({ payment_uses: { [paid]: 10000 } });
    // a receipt's request that may exist at the provider: a member who asked for it cannot close it as checked
    await asAdmin((q) =>
      q("update app.invoice_issue_requests set status = 'unrecorded', error_code = 'check_provider', requested_by = $2, finished_at = now() where id = $1", [replacement.request_id, member.id]),
    );
    await asAdmin((q) => q("update app.jobs set status = 'done', lease_id = null, locked_until = null, finished_at = now() where kind = 'invoice.issue' and status in ('queued', 'running', 'failed')"));
    expect(await pgError(run(member, (q) => q("select public.invoice_issue_close($1, $2)", [org, replacement.request_id])))).toMatchObject({ hint: "invoice_issue:check_admin" });
    expect(await run(admin, async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.invoice_issue_close($1, $2) as r", [org, replacement.request_id])).r)).toEqual({
      status: "unrecorded",
      code: "checked",
    });
    await closeRequests();
  });

  it("H1: the late answer names the document's date, nothing of the customer", async () => {
    const begun = await begin(owner, { doc_type: "proforma" });
    const id = begun.request_id as string;
    const job = await claimJob(id);
    await claimOf(job);
    expect(await record(job, { ok: false, code: "throttled", final: false })).toMatchObject({ status: "pending" });
    await asService((q) => q("select public.finish_job($1, $2, false, 'throttled', false)", [job.id, job.lease]));
    await run(owner, (q) => q("select public.invoice_issue_close($1, $2)", [org, id]));
    await asAdmin((q) => q("update app.jobs set next_run_at = now() where id = $1", [job.id]));
    const late = await claimJob(id);
    const answer = await claimOf(late);
    // owner (477) ג: and the match (ids, codes and amounts only)
    expect(Object.keys(answer).sort()).toEqual(["credentials", "doc_date", "late", "match", "provider", "request_id"]);
    expect(Object.keys(answer.match as Record<string, unknown>).sort()).toEqual(["customer_ref", "date", "kept_client_id", "original_provider_document_id", "recorded_ids", "total_agorot", "type"]);
    await finishJob(late);
    await closeRequests();
  });

  it("480 ג: a different total from the provider is recorded as the provider's, ours kept, marked and told once", async () => {
    const begun = await begin(owner, { doc_type: "tax_invoice" });
    const job = await claimJob(begun.request_id as string);
    await claimOf(job);
    const done = await record(job, {
      ok: true,
      provider_document_id: `m_${randomUUID()}`,
      number: "7001",
      allocation: { status: "allocated", number: "123456789" },
      provider_totals: { total_agorot: 11801, net_agorot: 10000, vat_agorot: 1801 },
    });
    await finishJob(job);
    const doc = await asAdmin((q) =>
      one<{ amount_agorot: string; net_agorot: string; vat_agorot: string; expected_total_agorot: string; rounding_review_at: string | null }>(
        q,
        "select amount_agorot, net_agorot, vat_agorot, expected_total_agorot, rounding_review_at from public.accounting_documents where id = $1",
        [done.document_id],
      ),
    );
    expect(doc).toMatchObject({ amount_agorot: "11801", net_agorot: "10000", vat_agorot: "1801", expected_total_agorot: "11800" });
    expect(doc.rounding_review_at).not.toBeNull();
    const told = await asAdmin((q) => q<{ user_id: string }>("select user_id from public.notifications where organization_id = $1 and title = 'הפרש עיגול לבדיקה' and body like '%7001%'", [org]));
    expect(told.rows.map((r) => r.user_id).sort()).toEqual([owner.id, admin.id].sort());
    // members cannot clear it; owners and admins can, once
    const refused = await pgError(run(member, (q) => q("select public.accounting_document_rounding_clear($1, $2)", [org, done.document_id])));
    expect(refused.code).toBe("42501");
    await run(admin, (q) => q("select public.accounting_document_rounding_clear($1, $2)", [org, done.document_id]));
    expect(await pgError(run(admin, (q) => q("select public.accounting_document_rounding_clear($1, $2)", [org, done.document_id])))).toMatchObject({ hint: "document:no_rounding_review" });
    // the same total: nothing marked
    const same = await begin(owner, { doc_type: "tax_invoice" });
    const job2 = await claimJob(same.request_id as string);
    await claimOf(job2);
    const done2 = await record(job2, { ok: true, provider_document_id: `m_${randomUUID()}`, number: "7002", allocation: { status: "not_needed" }, provider_totals: { total_agorot: 11800 } });
    await finishJob(job2);
    expect(await asAdmin((q) => one<{ r: string | null }>(q, "select rounding_review_at as r from public.accounting_documents where id = $1", [done2.document_id]))).toEqual({ r: null });
  });

  it("L2: another account is refused while a request is open; then the kept customer and product ids are set aside", async () => {
    const begun = await begin(owner, { doc_type: "proforma" });
    expect(await pgError(setKey(owner, org, envelope(), ref()))).toMatchObject({ code: "P0001", hint: "invoice:account_busy" });
    // the same account is not "another"
    await setKey(owner, org, envelope(), (await stored(org)).account_ref);
    await closeRequests();
    // an open documents pull of the old account holds it too
    const pull = await asAdmin(async (q) =>
      (await one<{ id: string }>(q, "insert into app.invoice_document_pulls (organization_id, kind, provider, from_date, to_date) values ($1, 'pull', 'morning', current_date - 1, current_date) returning id", [org])).id,
    );
    expect(await pgError(setKey(owner, org, envelope(), ref()))).toMatchObject({ hint: "invoice:account_busy" });
    await asAdmin((q) => q("update app.invoice_document_pulls set status = 'done', finished_at = now() where id = $1", [pull]));
    void begun;
    await asAdmin((q) =>
      q("insert into app.invoice_provider_customers (organization_id, provider, contact_id, provider_customer_id, details_sha256) values ($1, 'morning', $2, 'cli-1', $3)", [org, contact, "0".repeat(64)]),
    );
    await setKey(owner, org, envelope(), ref());
    expect(await asAdmin(async (q) => (await one<{ n: string }>(q, "select count(*)::text as n from app.invoice_provider_customers where organization_id = $1 and provider = 'morning'", [org])).n)).toBe("0");
    expect((await stored(org)).verified_at).toBeNull();
  });

  it("481 ב: the connection test, service role only, 5 per business in 10 minutes, a lease used once", async () => {
    const claim = (orgId = org, user = owner.id) =>
      asService(async (q) => (await one<{ r: Record<string, unknown> }>(q, "select public.invoice_provider_test_claim($1, $2) as r", [orgId, user])).r);
    const finish = (lease: unknown, result: string) =>
      asService(async (q) => (await one<{ r: string }>(q, "select public.invoice_provider_test_finish($1, $2, $3) as r", [org, lease, result])).r);
    expect((await pgError(run(owner, (q) => q("select public.invoice_provider_test_claim($1, $2)", [org, owner.id])))).code).toBe("42501");
    expect((await pgError(run(owner, (q) => q("select public.invoice_provider_test_finish($1, $2, 'ok')", [org, randomUUID()])))).code).toBe("42501");
    expect(await claim(org, member.id)).toEqual({ refused: "not_found" });
    expect(await claim(org, outsider.id)).toEqual({ refused: "not_found" });
    const first = await claim();
    const secret = await stored(org);
    expect(first).toMatchObject({ organization_id: org, envelope: secret.envelope, account_ref: secret.account_ref, environment: "sandbox" });
    expect(await finish(first.lease, "key_refused")).toBe("key_refused");
    expect((await stored(org)).last_error_code).toBe("key_refused");
    expect(await finish(first.lease, "ok")).toBe("expired");
    const second = await claim();
    expect(await finish(second.lease, "something else")).toBe("other");
    const third = await claim();
    expect(await finish(third.lease, "ok")).toBe("ok");
    expect(await stored(org)).toMatchObject({ last_error_code: null });
    expect((await stored(org)).verified_at).not.toBeNull();
    await claim();
    await claim();
    expect(await claim()).toMatchObject({ refused: "rate" });
    // the switch off: refused
    await asAdmin((q) => q("update app.invoice_provider_tests set window_start = now() - interval '11 minutes' where organization_id = $1", [org]));
    await setting("invoice_provider_morning", "");
    expect(await claim()).toEqual({ refused: "switched_off" });
    await setting("invoice_provider_morning", "on");
  });

  it("a disconnect or a switch to the fake empties the key", async () => {
    await run(owner, (q) => q("select public.invoice_provider_disconnect($1)", [org]));
    expect(await stored(org)).toMatchObject({ envelope: null, key_version: null, verified_at: null });
    await setKey(owner, org, envelope(), ref());
    await setting("invoice_provider_fake", "on");
    await run(owner, (q) => q("select public.invoice_provider_connect($1, 'fake')", [org]));
    expect((await stored(org)).envelope).toBeNull();
    expect(await settings(org)).toMatchObject({ provider: "fake", status: "connected" });
  });

  it("the new functions are the reviewed ones, with their grants", async () => {
    const names = PINNED;
    const rows = await asAdmin(
      async (q) =>
        (
          await q<{ name: string; md5: string; acl: string | null }>(
            `select n.nspname || '.' || p.proname as name, md5(replace(pg_get_functiondef(p.oid), chr(13), '')) as md5, p.proacl::text as acl
               from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname || '.' || p.proname = any($1::text[])`,
            [names],
          )
        ).rows,
    );
    expect(Object.fromEntries(rows.map((r) => [r.name, r.md5]))).toEqual(REVIEWED_MD5);
    const acl = Object.fromEntries(rows.map((r) => [r.name, r.acl ?? ""]));
    for (const name of ["public.invoice_provider_secret_set", "public.invoice_provider_connect_try", "public.invoice_provider_offered", "public.accounting_document_rounding_clear"]) {
      expect(acl[name], name).toContain("authenticated=X");
      expect(acl[name], name).not.toMatch(/(^|[{,])anon=|(^|[{,])=X/);
    }
    for (const name of ["public.invoice_provider_test_claim", "public.invoice_provider_test_finish"]) {
      expect(acl[name], name).toContain("service_role=X");
      expect(acl[name], name).not.toMatch(/authenticated=|anon=|(^|[{,])=X/);
    }
    for (const name of PINNED.filter((n) => n.startsWith("app."))) {
      expect(acl[name], name).not.toMatch(/authenticated=|anon=|service_role=|(^|[{,])=X/);
    }
  });
});

const PINNED = [
  "app.invoice_provider_credentials",
  "app.invoice_provider_secrets_clear",
  "app.invoice_provider_holder_open",
  "app.invoice_provider_mark_verified",
  "app.invoice_issue_requests_verify",
  "app.invoice_document_pulls_verify",
  "app.invoice_issue_payment_ids",
  "app.invoice_payment_locks",
  "app.invoice_payment_backed",
  "app.invoice_issue_payments_of",
  "app.invoice_issue_payments_cover",
  "app.invoice_rounding_notice",
  "public.invoice_provider_secret_set",
  "public.invoice_provider_connect_try",
  "public.invoice_provider_offered",
  "public.invoice_provider_test_claim",
  "public.invoice_provider_test_finish",
  "public.accounting_document_rounding_clear",
];

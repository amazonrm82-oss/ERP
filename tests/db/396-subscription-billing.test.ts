import { createHmac, randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asMfaUser, asService, asUser, closePool, count, createOrg, createUser, pgError, type Query } from "./helpers";

import fixture from "../unit/fixtures/billing-rules.json";

afterAll(closePool);

type U = { id: string; email: string };
type Job = { id: string; lease: string };
type Answer = Record<string, unknown>;

// BIL-02..BIL-07 (owner (419) א, answers (458) ב, (459) ב, (460) א, (461) ב): Mexuz's own billing of a business against the
// fake clearing provider. The worker's and the webhook's service_role functions and the rules they lean on are pinned by
// md5(pg_get_functiondef) without carriage returns; a change needs a fresh independent review (ids only in the queue; the
// request id is the provider's idempotency key; a charge that may have reached the provider ends 'unrecorded' and is closed
// only by Mexuz staff; the webhook charges nothing). Values filled by the writer of 021345-021348; reviewed before merge (an
// independent review and four delta reviews; md5 checked on hosted 23 November 2026).
const REVIEWED_MD5: Record<string, string> = {
  // SMS-04 / BIL-13 (021385, owner (510) א): one line, a pack's charge refused 'billing:closed' when
  // app.billing_sms_pack_refusal no longer holds; reviewed before merge (an independent review and two delta reviews;
  // md5 checked on hosted 25 November 2026). WA-06 (021492, owner (751) א): one more line, a WhatsApp wallet pack's charge
  // refused 'billing:closed' when app.billing_whatsapp_pack_refusal no longer holds; rechecked: nothing else changed;
  // reviewed before merge (an independent review and two delta reviews, 15 December 2026). BIL-13 (021627, owner (822) א):
  // one more line, an AI pack's charge refused 'billing:closed' when app.billing_ai_pack_refusal no longer
  // holds; rechecked: nothing else changed; needs its independent review before merge. BIL-13 storage add-ons (021632, owner
  // (862) ג): two more lines, a storage add-on charge refused 'billing:closed' when app.storage_addon_refusal no longer
  // holds and 'changed' when the period end or the size in force moved; rechecked: nothing else changed; needs its review
  "public.billing_claim": "be8ee1b20b2a6c9c16ae173015087030",
  "public.billing_record": "9f25f1d7f01d0f336f7737092e4ebbe2",
  // RVW-141 (021395): token.saved for a setup request is refused (the request ends failed) when the request is more than
  // an hour old or its requester is no longer an active owner; rechecked: nothing else in the body changed, the token is
  // still judged by app.billing_token_ok before the rate and the event id, and the charge branch is unchanged
  "public.billing_webhook": "3e329513eecf7786e6a361b2dc1f4d59",
  "app.billing_job_request": "31a45c29623fc4252bd87e2792095073",
  // SMS-04 / BIL-13 (021385, owner (510) א): a paid pack grants its segments once (app.billing_sms_grants,
  // app.sms_balance_move 'purchase') and never reopens the business; reviewed before merge (an independent review and
  // two delta reviews; md5 checked on hosted 25 November 2026)
  // WA-06 (021492): a paid WhatsApp wallet pack loads once (app.billing_whatsapp_grants, app.whatsapp_balance_move
  // 'purchase') and never reopens the business; rechecked: the subscription branches, the invoice and the SMS pack branch are
  // unchanged; reviewed before merge (an independent review and two delta reviews, 15 December 2026)
  // BIL-13 (021627): a paid AI pack loads its credits once (app.billing_ai_grants, app.ai_credit_move 'purchase') and never
  // reopens the business; rechecked: the subscription, SMS and WhatsApp branches and the invoice are unchanged; needs its
  // independent review before merge
  // BIL-13 storage add-ons (021632, owner (862) ג, (864) א): a paid storage add-on charge sets the size once
  // (app.billing_storage_grants) and drops a scheduled smaller size; a paid renewal folds a smaller size or removal scheduled
  // for its period's start; a storage add-on never reopens the business; rechecked: the other branches and the invoice are
  // unchanged; needs its review before merge. Review of f28ff2a0 (medium): a paid purchase clears a held add-on (it lapsed
  // unpaid and must be chosen again); rechecked: only that block added. Delta review of 1b111afe: the add-on's monthly price
  // paid is kept (storage_addons.paid_monthly_agorot) from the add-on charge and the paid renewal; rechecked: only those lines.
  // Review of f720ff13: the add-on's paid-through day (storage_addons.paid_through) is set by a paid add-on charge and by a
  // paid renewal that billed it; a paid renewal or purchase that did not bill it clears it; rechecked: only the add-on lines.
  // Review of be4ae4af: before clearing, the owners are told once that it stopped counting (app.storage_addon_tell_stopped);
  // rechecked: only those two calls added. Review of 706a4cc3: those calls pass p_ended = true, so the notice goes even while
  // the add-on still counts (a purchase inside the grace); rechecked: only that argument changed
  // merged as 021632 (24 December 2026): the four storage add-on pins below changed only by the renumbered comment lines (021629 -> 021632)
  "app.billing_apply_paid": "9e01c973a51ba8af8ca1aa7c3c207139",
  // SMS-04 / BIL-13 (021385, the lead's review): a failed, ours-failed or unclear SMS pack charge tells the owners in a
  // pack's own words (three new branches before the subscription ones, which are unchanged); reviewed before merge (an
  // independent review and two delta reviews; md5 checked on hosted 25 November 2026)
  // WA-06 (021492): three more branches in a wallet pack's own words beside the SMS pack's; the subscription branches are
  // unchanged; reviewed before merge (an independent review and two delta reviews, 15 December 2026)
  // BIL-13 (021627): three more branches in an AI pack's own words beside the wallet's; the other branches are
  // unchanged; needs its independent review before merge
  // BIL-13 storage add-ons (021632): three more branches in the add-on's own words; the other branches are unchanged; needs its
  // review before merge
  "app.billing_charge_end": "38057cd9a7f69b20dd7474880f7d328d",
  "app.billing_close_for_payment": "ec659c363b054b4c0e1283ca01ec4e91",
  // BIL-10 (021371, owner (505) ב): also reopens a business the cancel run closed, ends its cancel row and clears the flag
  // (its BIL-11 row is left to BIL-11's own run); reviewed before merge (an independent review and two delta reviews;
  // md5 checked on hosted 24 November 2026)
  "app.billing_reopen": "7697f3216e14a1f6b69cd8369a865ead",
  "app.billing_save_method": "62728d1ca638dd8a19a75616c87b6bfe",
  // owner (461) ב: the payment-method page under the owner's own session (authenticated definers, no service key)
  "public.billing_method_begin": "9f9d9fcaa29c191cd4d8e74c3cbe056b",
  "public.billing_method_record": "8aac1242517296cf8dc5fd056867c2f9",
  // review of 40ad5ce7: the try rule, the reopen rule and the counted-failure step
  "app.billing_try_counts": "e070c6b3bfa16adaecd6d2899f492451",
  "app.billing_our_code": "3e7a896bf537d99443ec224ce54889e0",
  // BIL-10 (021371, owner (505) ב): a business the cancel run closed (app.billing_cancel_reopenable);
  // reviewed before merge (an independent review and two delta reviews; md5 checked on hosted 24 November 2026)
  "app.billing_reopenable": "4904edb0c96fed97b50f2200aec85b6a",
  "app.billing_status_ok": "0ad26708a686f98d6c8fe091781a09f3",
  "app.billing_renewal_failed": "29b7f2c254961aff7128493fb052e8a0",
  // RVW-141 (021395): the last update also ends 'page_ready' setup requests older than an hour (no money moves; a setup
  // has no job); rechecked: the charge and invoice loops are unchanged
  "app.billing_mark_stale": "41c7218223a9cb5cb027bbd6d1b5baab",
  "public.platform_billing_close": "dd2d3152a28258f186ace512a4a6029b",
  // delta review: the token's shape and binding, the page hosts, our failure days
  "app.billing_token_ok": "bfd1b47160b06f1636d36db7ab233f6e",
  // owner (464) ב, 23 November 2026: redefined in 021349, its own secret (billing_method_signing_secret), no sub-key; reviewed
  "app.billing_token_bound": "55fc1aa07b3281797c9ae347d4c81dae",
  "app.billing_page_hosts": "f3854ed9bae528beda1248ca3fcf8856",
  "app.billing_our_failure_days": "ee33e2ebc70a71229c579b7586e69f2e",
  // BIL-10 (021371, owner (504) ב): raises billing:cancel_scheduled; reviewed before merge (an independent review and
  // two delta reviews; md5 checked on hosted 24 November 2026)
  "public.billing_change_begin": "656b73279aa7da49be80797fa5d2ec92",
  // delta review M1: staff's resume of a stopped cycle
  "public.platform_billing_resume": "7ea36cbfe461db57ef9a16f1477101d5",
  "public.platform_billing": "d7941c2c7c70f87aa2e5cb94c270a6f9",
  // BIL-13 storage add-ons (021632): the held add-on's monthly price times the cycle's months joins the renewal's net, read
  // after the subscription row is taken FOR SHARE, and its GB and amount are kept on the request; rechecked: the selection,
  // the seats, the plan price, the VAT and the job are unchanged; reviewed (an independent review of 91b2f9f4). Its low
  // finding: the add-on is not read (nothing billed) while the plan has no storage cap (app.storage_base_gb null); rechecked:
  // only that condition changed; needs a delta review before merge
  // Owner (862)-(865) (021632 rebuilt): the renewal bills the size in force in the renewed period (the scheduled one when its
  // day came, app.storage_addon_renewal_gb) at the price holders pay now (app.storage_addon_price_at); rechecked: only the
  // add-on lines changed; needs its review before merge. Review of f28ff2a0: the subscription row is taken FOR UPDATE (the
  // lock app.billing_apply_paid takes on the zero-total path, so no share-to-update upgrade) and the add-on is priced at the
  // renewed period's start (app.billing_day_start); rechecked: only those two lines changed. Delta review of 1b111afe: the
  // request also keeps that monthly price (storage_addon_monthly_agorot); rechecked: only that variable and column added
  "app.queue_billing_renewals": "1fa8108b675e9594923584e21f3952d6",
};

const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];

describe("subscription billing (BIL-02..BIL-07)", () => {
  let owner: U, admin: U, member: U, finance: U, support: U, otherOwner: U, platformOwner: U;
  let org: string, otherOrg: string;
  let plan: { key: string; monthly: number; annual: number; unit: string };

  const hint = async (p: Promise<unknown>) => {
    const e = await pgError(p);
    return e.hint ?? e.code;
  };
  const rpc = (u: U, sql: string, params: unknown[]) => asUser(u.id, async (q) => (await one<{ r: Answer }>(q, `select ${sql} as r`, params)).r);
  const summary = (u: U, o = org) => rpc(u, "public.billing_summary($1)", [o]);
  const quote = (u: U, seats: number, cycle = "monthly", p = plan.key) => rpc(u, "public.billing_quote($1, $2, $3, $4)", [org, p, cycle, seats]);
  const change = (u: U, seats: number, total: number, key = randomUUID(), cycle = "monthly", p = plan.key) =>
    rpc(u, "public.billing_change_begin($1, $2, $3, $4, $5, $6)", [org, key, p, cycle, seats, total]);
  const methodBegin = (u: U, key = randomUUID(), o = org) => rpc(u, "public.billing_method_begin($1, $2, 'fake')", [o, key]);
  const methodRecord = (u: U, request: string, result: Answer, o = org) => rpc(u, "public.billing_method_record($1, $2, $3)", [o, request, JSON.stringify(result)]);
  const ciphertext = `ps1.1.${"a".repeat(16)}.${"b".repeat(40)}.${"c".repeat(22)}`;
  const token = { ciphertext, last4: "4242", exp_month: 12, exp_year: 2030 };
  // delta review NEW-1, owner (464) ב: the server's binding (method.ts tokenBindingText, app.billing_token_bound) under its
  // own secret, billing_method_signing_secret (32 characters at least)
  const SERVER_SECRET = "bil-test-method-signing-secret-0123456789";
  let priorSecret: string | null = null;
  const bound = (requestId: string, t: typeof token = token) => ({
    ...t,
    // owner (464) ב: HMAC-SHA256(billing_method_signing_secret, the text), no sub-key
    binding: createHmac("sha256", SERVER_SECRET)
      .update(`mexuz-billing-token|${requestId}|${t.ciphertext}|${t.last4}|${t.exp_month}|${t.exp_year}`, "utf8")
      .digest("hex"),
  });

  const claimJob = async (request: string): Promise<Job> => {
    const wanted = (await asAdmin((q) => one<{ j: string }>(q, "select job_id as j from app.billing_requests where id = $1", [request]))).j;
    await asAdmin((q) => q("update app.jobs set next_run_at = now() where id = $1", [wanted]));
    const rows = await asService(async (q) => (await one<{ r: Job[] }>(q, "select public.claim_jobs(array['billing.charge'], 100) as r")).r);
    for (const other of rows.filter((x) => x.id !== wanted)) await asService((q) => q("select public.finish_job($1, $2, false, null, false, false)", [other.id, other.lease]));
    const job = rows.find((x) => x.id === wanted);
    if (!job) throw new Error("the request's job was not claimed");
    return job;
  };
  const claim = (job: Job) => asService(async (q) => (await one<{ r: Answer }>(q, "select public.billing_claim($1, $2) as r", [job.id, job.lease])).r);
  const record = (job: Job, answer: Answer) =>
    asService(async (q) => (await one<{ r: Answer }>(q, "select public.billing_record($1, $2, $3) as r", [job.id, job.lease, JSON.stringify(answer)])).r);
  const finish = (job: Job, ok = true) => asService((q) => q("select public.finish_job($1, $2, $3, null, false)", [job.id, job.lease, ok]));
  const request = (id: string) =>
    asAdmin((q) => one<{ status: string; code: string | null; attempt: number }>(q, "select status, error_code as code, attempt from app.billing_requests where id = $1", [id]));
  const orgStatus = (o = org) => asAdmin(async (q) => (await one<{ s: string }>(q, "select status::text as s from public.organizations where id = $1", [o])).s);
  const webhook = (event: Answer) => asService(async (q) => (await one<{ r: Answer }>(q, "select public.billing_webhook('fake', $1) as r", [JSON.stringify(event)])).r);
  const notices = (title: string) => asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and user_id = $2 and title = $3", [org, owner.id, title]));

  // a saved method through the owner's own session (owner (461) ב)
  const saveMethod = async () => {
    const begun = await methodBegin(owner);
    expect(begun.status).toBe("pending");
    expect(await methodRecord(owner, begun.request_id as string, { ok: true, provider_page_id: `fake_page_${begun.request_id}`, token: bound(begun.request_id as string) })).toEqual({ status: "saved" });
  };
  // a purchase paid by the worker: its request id
  const buy = async (seats = 3): Promise<string> => {
    const q = await quote(owner, seats);
    const r = await change(owner, seats, q.total_agorot as number);
    expect(r.status).toBe("pending");
    const job = await claimJob(r.request_id as string);
    expect(await claim(job)).toMatchObject({ mode: "charge", provider: "fake", amount_agorot: q.total_agorot });
    const paid = await record(job, { mode: "charge", ok: true, provider_payment_id: `fake_charge_${randomUUID().slice(0, 8)}` });
    expect(paid.status).toBe("invoice");
    expect(await record(job, { mode: "invoice", ok: true, provider_document_id: "fake_invoice_1", emailed: true })).toEqual({ status: "issued" });
    await finish(job);
    return r.request_id as string;
  };
  // the paid period ends today: the daily job renews it
  const periodEndsToday = (daysAgo = 0) =>
    asAdmin((q) =>
      q(
        "update public.subscriptions set current_period_end = app.billing_day_start(organization_id, app.billing_today(organization_id) - $2::integer), current_period_start = app.billing_day_start(organization_id, app.billing_today(organization_id) - 30 - $2::integer) where organization_id = $1",
        [org, daysAgo],
      ),
    );
  const renew = () => asAdmin(async (q) => (await one<{ n: number }>(q, "select app.queue_billing_renewals() as n")).n);
  const renewal = (attempt: number) =>
    asAdmin(async (q) => (await q<{ id: string }>("select id from app.billing_requests where organization_id = $1 and purpose = 'renewal' and attempt = $2 order by created_at desc", [org, attempt])).rows[0]?.id);

  beforeAll(async () => {
    owner = await createUser("bil-owner");
    org = await createOrg(owner.id, "עסק החיובים");
    admin = await addMember(org, owner.id, "admin", "bil-admin");
    member = await addMember(org, owner.id, "member", "bil-member");
    otherOwner = await createUser("bil-other");
    otherOrg = await createOrg(otherOwner.id, "עסק אחר");
    finance = await createUser("bil-finance");
    support = await createUser("bil-support");
    platformOwner = await createUser("bil-platform-owner");
    await asAdmin(async (q) => {
      await q("insert into app.platform_staff (user_id, role) values ($1, 'finance') on conflict (user_id) do update set role = excluded.role", [finance.id]);
      await q("insert into app.platform_staff (user_id, role) values ($1, 'support') on conflict (user_id) do update set role = excluded.role", [support.id]);
      await q("insert into app.platform_staff (user_id, role) values ($1, 'owner') on conflict (user_id) do update set role = excluded.role", [platformOwner.id]);
      await q("insert into app.settings (key, value) values ('billing_fake', 'on') on conflict (key) do update set value = excluded.value");
      priorSecret = (await q<{ v: string }>("select value as v from app.settings where key = 'billing_method_signing_secret'")).rows[0]?.v ?? null;
      await q("insert into app.settings (key, value) values ('billing_method_signing_secret', $1) on conflict (key) do update set value = excluded.value", [SERVER_SECRET]);
      await q("update app.job_kind_seen set last_claimed_at = now() where kind = 'billing.charge'");
    });
    plan = await asAdmin((q) =>
      one<{ key: string; monthly: number; annual: number; unit: string }>(
        q,
        "select key, price_monthly_agorot::int as monthly, price_annual_agorot::int as annual, price_unit as unit from public.plans where availability = 'available' and price_unit = 'seat' and price_monthly_agorot > 0 order by position limit 1",
      ),
    );
    expect(plan).toBeDefined();
  });

  afterAll(async () => {
    await asAdmin(async (q) => {
      await q("delete from app.platform_staff where user_id = any($1::uuid[])", [[finance.id, support.id, platformOwner.id]]);
      await q("delete from app.settings where key = 'billing_fake'");
      if (priorSecret === null) await q("delete from app.settings where key = 'billing_method_signing_secret'");
      else await q("update app.settings set value = $1 where key = 'billing_method_signing_secret'", [priorSecret]);
    });
  });

  it("the pure rules equal the shared fixture", async () => {
    await asAdmin(async (q) => {
      for (const r of fixture.price) expect((await one<{ v: string | null }>(q, "select app.billing_price($1, $2, $3, $4, $5)::text as v", [r.monthly, r.annual, r.unit, r.cycle, r.seats])).v).toBe(r.expect === null ? null : String(r.expect));
      for (const r of fixture.period_end) expect((await one<{ v: string | null }>(q, "select app.billing_period_end($1::date, $2, $3)::text as v", [r.start, r.cycle, r.anchor])).v).toBe(r.expect);
      for (const r of fixture.prorate) expect((await one<{ v: string | null }>(q, "select app.billing_prorate($1, $2, $3)::text as v", [r.full, r.total, r.left])).v).toBe(r.expect === null ? null : String(r.expect));
      for (const r of fixture.vat) expect((await one<{ v: string | null }>(q, "select app.billing_vat($1, $2)::text as v", [r.net, r.rate])).v).toBe(r.expect === null ? null : String(r.expect));
    });
  });

  it("owners and admins read; only the owner acts; another business learns nothing", async () => {
    expect(await summary(member)).toEqual({ allowed: false });
    expect(await summary(otherOwner)).toEqual({ allowed: false });
    expect(await quote(member, 2)).toEqual({ allowed: false });
    const s = await summary(admin);
    expect(s).toMatchObject({ allowed: true, owner: false, method: null });
    expect(await hint(change(admin, 2, 0))).toBe("billing:owner");
    expect(await hint(methodBegin(admin))).toBe("billing:owner");
    expect(await hint(methodBegin(otherOwner))).toBe("billing:owner");
    expect(await hint(rpc(owner, "public.billing_scheduled_cancel($1)", [otherOrg]))).toBe("billing:owner");
    // the tables are not in the API
    for (const t of ["billing_accounts", "billing_requests", "billing_invoices"]) {
      expect((await pgError(asUser(owner.id, (q) => q(`select * from app.${t}`)))).code).toBe("42501");
    }
  });

  it("the worker's and the webhook's functions are service_role only", async () => {
    const grants = await asAdmin((q) =>
      q<{ f: string; auth: boolean; svc: boolean }>(
        `select p.proname as f, has_function_privilege('authenticated', p.oid, 'execute') as auth, has_function_privilege('service_role', p.oid, 'execute') as svc
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public' and p.proname in ('billing_claim', 'billing_record', 'billing_webhook')`,
      ),
    );
    expect(grants.rows).toHaveLength(3);
    for (const g of grants.rows) expect(g).toMatchObject({ auth: false, svc: true });
  });

  it("a quote refuses a seat count below the active seats and an unknown plan", async () => {
    expect(await quote(owner, 1)).toMatchObject({ refused: "billing:seats" });
    expect(await quote(owner, 3, "monthly", "no_such_plan")).toMatchObject({ refused: "billing:plan" });
    expect(await quote(owner, 3, "weekly")).toMatchObject({ refused: "billing:cycle" });
  });

  it("BIL-03: the payment-method page is made under the owner's own session, once per request", async () => {
    // a charge needs a method first
    const q = await quote(owner, 3);
    expect(q.action).toBe("purchase");
    expect(await hint(change(owner, 3, q.total_agorot as number))).toBe("billing:no_method");
    const begun = await methodBegin(owner);
    // another person, another business, or a malformed answer is refused
    expect(await hint(methodRecord(admin, begun.request_id as string, { ok: true, provider_page_id: "p", token }))).toBe("billing:owner");
    expect(await methodRecord(otherOwner, begun.request_id as string, { ok: true, provider_page_id: "p", token }, otherOrg)).toEqual({ status: "not_found" });
    expect((await pgError(methodRecord(owner, begun.request_id as string, { ok: true, provider_page_id: "p", hosted_url: "http://x" }))).code).toBe("22023");
    // delta review NEW-1: a ciphertext the owner's session made (unbound, wrongly bound, or bound to another request) is never kept
    const unbound = () => asAdmin((q2) => count(q2, "select 1 from app.platform_log where action = 'billing.method_unbound' and organization_id = $1", [org]));
    const unbound0 = await unbound();
    // owner (464) ב: a token bound the old way (a sub-key of the same value) for the right request is refused too
    const oldWay = (requestId: string) => ({
      ...token,
      binding: createHmac("sha256", createHmac("sha256", SERVER_SECRET).update("mexuz-billing-binding-v1", "utf8").digest())
        .update(`mexuz-billing-token|${requestId}|${token.ciphertext}|${token.last4}|${token.exp_month}|${token.exp_year}`, "utf8")
        .digest("hex"),
    });
    for (const make of [() => token, () => ({ ...token, binding: "0".repeat(64) }), () => bound(randomUUID()), oldWay]) {
      const other = await methodBegin(owner);
      const t = make(other.request_id as string);
      // delta review L1: answered 'unavailable' and logged for staff
      expect(await methodRecord(owner, other.request_id as string, { ok: true, provider_page_id: "p", token: t })).toEqual({ status: "unavailable" });
      expect(await request(other.request_id as string)).toMatchObject({ status: "failed", code: "token_unbound" });
    }
    // (the page rate limit: 5 an hour; these were asked "earlier")
    await asAdmin((q2) => q2("update app.billing_requests set created_at = now() - interval '2 hours' where organization_id = $1 and kind = 'setup' and id <> $2", [org, begun.request_id]));
    const noSecret = await methodBegin(owner);
    expect(await methodRecord(owner, noSecret.request_id as string, { ok: false, code: "no_binding_secret" })).toEqual({ status: "unavailable" });
    expect(await unbound()).toBe(unbound0 + 5);
    expect((await summary(owner)).method).toBeNull();
    expect(await methodRecord(owner, begun.request_id as string, { ok: true, provider_page_id: "fake_page_1", token: bound(begun.request_id as string) })).toEqual({ status: "saved" });
    // the same request is not taken twice; the same key answers the same request
    expect(await methodRecord(owner, begun.request_id as string, { ok: true, provider_page_id: "fake_page_2", token: bound(begun.request_id as string) })).toEqual({ status: "saved" });
    const key = randomUUID();
    const a = await methodBegin(owner, key);
    expect((await methodBegin(owner, key)).request_id).toBe(a.request_id);
    expect(await methodRecord(owner, a.request_id as string, { ok: false, code: "declined" })).toEqual({ status: "failed" });
    const s = await summary(admin);
    expect(s.method).toMatchObject({ last4: "4242", exp_month: 12, exp_year: 2030 });
    expect(JSON.stringify(s)).not.toContain(ciphertext);
    // no job is ever queued for a method page
    expect(await asAdmin((q2) => count(q2, "select 1 from app.billing_requests where organization_id = $1 and kind = 'setup' and job_id is not null", [org]))).toBe(0);
  });

  it("BIL-03: at most 5 pages an hour; nothing while the fake switch is off", async () => {
    const made = await asAdmin((q) => count(q, "select 1 from app.billing_requests where organization_id = $1 and kind = 'setup' and created_at > now() - interval '1 hour'", [org]));
    for (let i = made; i < 5; i += 1) await methodBegin(owner);
    expect(await hint(methodBegin(owner))).toBe("billing:rate");
    await asAdmin((q) => q("update app.billing_requests set created_at = now() - interval '2 hours' where organization_id = $1 and kind = 'setup'", [org]));
    await asAdmin((q) => q("update app.settings set value = 'off' where key = 'billing_fake'"));
    expect(await hint(methodBegin(owner))).toBe("billing:provider");
    await asAdmin((q) => q("update app.settings set value = 'on' where key = 'billing_fake'"));
  });

  it("BIL-02/04/07: a purchase is charged once by the worker, then takes effect with its invoice", async () => {
    await saveMethod();
    expect(await orgStatus()).toBe("trial");
    const before = await asAdmin(async (q) => (await one<{ n: number }>(q, "select last_number as n from app.billing_invoice_counter")).n);
    const q = await quote(owner, 3);
    const key = randomUUID();
    // the amount shown must still be the amount
    expect(await hint(change(owner, 3, (q.total_agorot as number) + 1, key))).toBe("billing:price_changed");
    const r = await change(owner, 3, q.total_agorot as number, key);
    expect((await change(owner, 3, q.total_agorot as number, key)).request_id).toBe(r.request_id);
    // one open charge at a time
    expect(await hint(change(owner, 4, (await quote(owner, 4)).total_agorot as number))).toBe("billing:busy");
    const job = await claimJob(r.request_id as string);
    // a stale lease gets nothing
    expect(await claim({ id: job.id, lease: randomUUID() })).toEqual({ refused: "stale" });
    expect(await record({ id: job.id, lease: randomUUID() }, { mode: "charge", ok: true, provider_payment_id: "x" })).toEqual({ status: "stale" });
    const c = await claim(job);
    expect(c).toMatchObject({ mode: "charge", request_id: r.request_id, token_ciphertext: ciphertext, amount_agorot: q.total_agorot, currency: "ILS" });
    // the job's payload holds the request id only
    expect(await asAdmin(async (q2) => (await one<{ p: Answer }>(q2, "select payload as p from app.jobs where id = $1", [job.id])).p)).toEqual({ request_id: r.request_id });
    const paid = await record(job, { mode: "charge", ok: true, provider_payment_id: "fake_charge_p1" });
    expect(paid).toMatchObject({ status: "invoice", invoice: { mode: "invoice", number: before + 1, total_agorot: q.total_agorot, to: owner.email } });
    expect(await record(job, { mode: "invoice", ok: true, provider_document_id: "fake_invoice_p1", emailed: true })).toEqual({ status: "issued" });
    await finish(job);
    expect(await orgStatus()).toBe("active");
    const s = await summary(owner);
    expect(s.subscription).toMatchObject({ plan_key: plan.key, status: "active", seats: 3, paid: true, billing_cycle: "monthly" });
    expect((s.invoices as Answer[])[0]).toMatchObject({ number: before + 1, status: "issued", emailed: true });
    // a second record of the same charge changes nothing
    expect((await request(r.request_id as string)).status).toBe("paid");
  });

  it("BIL-05/06: added seats are prorated now; fewer seats wait for the next cycle", async () => {
    const add = await quote(owner, 4);
    expect(add.action).toBe("seats");
    expect(add.total_agorot as number).toBeGreaterThan(0);
    expect(add.total_agorot as number).toBeLessThanOrEqual((add.next_period_net as number) * 2);
    const fewer = await quote(owner, 3, "annual");
    expect(fewer.action).toBe("schedule");
    expect(await change(owner, 3, 0, randomUUID(), "annual")).toMatchObject({ status: "scheduled" });
    expect((await summary(owner)).next).toMatchObject({ billing_cycle: "annual" });
    expect(await rpc(owner, "public.billing_scheduled_cancel($1)", [org])).toEqual({ status: "cancelled" });
    expect((await summary(owner)).next).toBeNull();
    // seats below those in use are never accepted
    expect(await hint(change(owner, 2, 0))).toBe("billing:seats");
  });

  it("an unclear charge ends unrecorded, blocks the next one, and only finance staff close it", async () => {
    const q = await quote(owner, 4);
    const r = await change(owner, 4, q.total_agorot as number);
    let job = await claimJob(r.request_id as string);
    await claim(job);
    expect(await record(job, { mode: "charge", ok: false, code: "timeout", final: false })).toEqual({ status: "pending", code: "timeout" });
    await finish(job, false);
    job = await claimJob(r.request_id as string);
    await claim(job);
    // a refusal after an earlier try does not prove the earlier one charged nothing
    expect(await record(job, { mode: "charge", ok: false, code: "declined", final: true })).toEqual({ status: "unrecorded", code: "declined" });
    await finish(job);
    expect(await notices("אנחנו בודקים חיוב של המנוי")).toBe(1);
    expect(((await summary(owner)).requests as Answer[])[0]).toMatchObject({ status: "unrecorded" });
    expect(await hint(change(owner, 5, (await quote(owner, 5)).total_agorot as number))).toBe("billing:busy");
    // the webhook only notes what the provider says
    const ev = { event_id: `ev_${randomUUID()}`, type: "charge.succeeded", request_id: r.request_id, provider_payment_id: "fake_charge_u1", amount_agorot: q.total_agorot, currency: "ILS" };
    expect(await webhook(ev)).toEqual({ status: "recorded" });
    expect(await webhook(ev)).toEqual({ status: "duplicate" });
    expect((await request(r.request_id as string)).status).toBe("unrecorded");
    // staff: support cannot close, a session without aal2 cannot, the owner of the business cannot
    const close = (u: U, outcome: string, mfa = true) =>
      (mfa ? asMfaUser : asUser)(u.id, async (q2) => (await one<{ r: Answer }>(q2, "select public.platform_billing_close($1, $2, 'נבדק מול הספק') as r", [r.request_id, outcome])).r);
    expect((await pgError(close(support, "charged"))).code).toBe("42501");
    expect((await pgError(close(finance, "charged", false))).code).toBe("42501");
    expect((await pgError(close(owner, "charged"))).code).toBe("42501");
    expect(await asMfaUser(finance.id, async (q2) => (await one<{ r: Answer[] }>(q2, "select public.platform_billing_unrecorded() as r")).r.some((x) => x.id === r.request_id))).toBe(true);
    expect(await close(finance, "charged")).toEqual({ status: "paid" });
    expect(await hint(close(finance, "not_charged"))).toBe("billing:closed_request");
    expect((await summary(owner)).subscription).toMatchObject({ seats: 4 });
    expect(await asAdmin((q2) => count(q2, "select 1 from app.platform_log where action = 'billing.close' and organization_id = $1", [org]))).toBe(1);
    // its invoice is issued by the worker
    const ij = await claimJob(r.request_id as string);
    expect(await claim(ij)).toMatchObject({ mode: "invoice", request_id: r.request_id });
    expect(await record(ij, { mode: "invoice", ok: true, provider_document_id: "fake_invoice_u1", emailed: false })).toEqual({ status: "issued" });
    await finish(ij);
  });

  it("(458) ב / (459) ב: a failed renewal is tried 3 times in 3 days, then the business is read-only; a payment opens it", async () => {
    await periodEndsToday();
    expect(await renew()).toBe(1);
    expect(await renew()).toBe(0);
    const fail = async (attempt: number) => {
      const id = await renewal(attempt);
      expect(id).toBeDefined();
      const job = await claimJob(id);
      expect(await claim(job)).toMatchObject({ mode: "charge" });
      expect(await record(job, { mode: "charge", ok: false, code: "card_declined", final: true })).toEqual({ status: "failed", code: "card_declined" });
      await finish(job);
      expect((await request(id)).attempt).toBe(attempt);
      // the next try comes on the next business day, not the same one
      expect(await renew()).toBe(0);
      await asAdmin((q) => q("update app.billing_requests set finished_at = finished_at - interval '1 day' where id = $1", [id]));
    };
    await fail(1);
    expect(await notices("החיוב החודשי של המנוי לא עבר")).toBe(1);
    expect(await renew()).toBe(1);
    await fail(2);
    expect(await notices("החיוב החודשי של המנוי לא עבר")).toBe(1);
    expect(await orgStatus()).toBe("active");
    expect(await renew()).toBe(1);
    await fail(3);
    expect(await orgStatus()).toBe("read_only");
    expect(await notices("העסק עבר לקריאה בלבד")).toBe(1);
    // no fourth try
    expect(await renew()).toBe(0);
    // the owner pays again from the plan screen: the business opens
    const q = await quote(owner, 4);
    expect(q.action).toBe("purchase");
    await buy(4);
    expect(await orgStatus()).toBe("active");
  });

  // a renewal try that ends as the customer's failure
  const failTry = async (attempt: number, code = "card_declined") => {
    const id = await renewal(attempt);
    expect(id).toBeDefined();
    const job = await claimJob(id);
    expect(await claim(job)).toMatchObject({ mode: "charge" });
    await record(job, { mode: "charge", ok: false, code, final: true });
    await finish(job);
    return id;
  };
  const backdate = (id: string) =>
    asAdmin((q) => q("update app.billing_requests set finished_at = finished_at - interval '1 day', closed_at = closed_at - interval '1 day' where id = $1", [id]));
  const staffSql = (sql: string, params: unknown[]) => asMfaUser(platformOwner.id, (q) => q(sql, params));

  it("review 3 / 5 (459) ב: a hand status after billing's closure is never opened by a payment, even after a hand plan change", async () => {
    // another cycle start than the test before (its start already had its 3 tries)
    await periodEndsToday(1);
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      expect(await renew()).toBe(1);
      await backdate(await failTry(attempt));
    }
    expect(await orgStatus()).toBe("read_only");
    // closed because of payment: the owner may pay; a purchase is asked
    const q = await quote(owner, 4);
    const pending = await change(owner, 4, q.total_agorot as number);
    expect(pending.status).toBe("pending");
    // staff suspend by hand, then change the plan by hand (the assignment row is overwritten by 'subscription')
    await staffSql("select public.platform_set_org_status($1, 'suspended', 'בדיקה ידנית')", [org]);
    await staffSql("select public.platform_update_subscription($1, $2, 4, null, 'שינוי ידני')", [org, plan.key]);
    expect(await asAdmin(async (q2) => (await one<{ k: string }>(q2, "select kind as k from app.platform_assignments where organization_id = $1", [org])).k)).toBe("subscription");
    // review 5: the waiting charge is refused at the claim, and nothing new can be asked
    const job = await claimJob(pending.request_id as string);
    expect(await claim(job)).toEqual({ refused: "billing:closed" });
    await finish(job);
    expect(await hint(change(owner, 4, q.total_agorot as number))).toBe("billing:closed");
    expect(await asAdmin(async (q2) => (await one<{ r: boolean }>(q2, "select app.billing_reopen($1) as r", [org])).r)).toBe(false);
    expect(await orgStatus()).toBe("suspended");
    await staffSql("select public.platform_set_org_status($1, 'active', 'חזרה')", [org]);
  });

  it("review 3: a trial-end closure opens on payment only while no hand status came after it", async () => {
    await asAdmin(async (q) => {
      await q("update public.organizations set status = 'read_only' where id = $1", [otherOrg]);
      await q(
        "insert into app.trial_end_transitions (organization_id, grace_starts_at, read_only_at, closes_at, read_only_done_at) values ($1, now() - interval '20 days', now() - interval '6 days', now() + interval '1 day', now() - interval '6 days')",
        [otherOrg],
      );
    });
    const reopenable = async () => asAdmin(async (q) => (await one<{ r: boolean }>(q, "select app.billing_reopenable($1) as r", [otherOrg])).r);
    expect(await reopenable()).toBe(true);
    await asAdmin((q) => q("select app.log_platform('organization.status', $1, '{}'::jsonb)", [otherOrg]));
    expect(await reopenable()).toBe(false);
  });

  it("review 1: an unclear renewal try staff close as not charged counts as a failed try; the third makes the business read-only", async () => {
    await periodEndsToday(2);
    const notice1 = await notices("החיוב החודשי של המנוי לא עבר");
    expect(await renew()).toBe(1);
    const first = await renewal(1);
    await asAdmin((q) => q("update app.billing_requests set status = 'unrecorded', finished_at = now() where id = $1", [first]));
    // an unclear try stops new tries until staff close it
    expect(await renew()).toBe(0);
    await asMfaUser(finance.id, (q) => q("select public.platform_billing_close($1, 'not_charged', 'לא חויב אצל הספק')", [first]));
    expect(await notices("החיוב החודשי של המנוי לא עבר")).toBe(notice1 + 1);
    // the next try comes the next day, not on the day of the close
    expect(await renew()).toBe(0);
    await backdate(first);
    expect(await renew()).toBe(1);
    await backdate(await failTry(2));
    expect(await renew()).toBe(1);
    const third = await renewal(3);
    await asAdmin((q) => q("update app.billing_requests set status = 'unrecorded', finished_at = now() where id = $1", [third]));
    expect(await orgStatus()).toBe("active");
    await asMfaUser(finance.id, (q) => q("select public.platform_billing_close($1, 'not_charged', 'לא חויב אצל הספק')", [third]));
    expect(await orgStatus()).toBe("read_only");
    await backdate(third);
    expect(await renew()).toBe(0);
    await buy(4);
    expect(await orgStatus()).toBe("active");
  });

  it("review 4 / 10: a failure on Mexuz's side is not the customer's try; a pending invoice is queued again once", async () => {
    await periodEndsToday(3);
    const before = { monthly: await notices("החיוב החודשי של המנוי לא עבר"), plain: await notices("החיוב של המנוי לא עבר") };
    const logged = () => asAdmin((q) => count(q, "select 1 from app.platform_log where action = 'billing.our_failure' and organization_id = $1", [org]));
    const logs = await logged();
    expect(await renew()).toBe(1);
    const ours = await failTry(1, "secret_key_missing");
    expect(await request(ours)).toMatchObject({ status: "failed", code: "secret_key_missing" });
    expect(await logged()).toBe(logs + 1);
    expect({ monthly: await notices("החיוב החודשי של המנוי לא עבר"), plain: await notices("החיוב של המנוי לא עבר") }).toEqual(before);
    const warnings = await asMfaUser(support.id, async (q) => (await one<{ r: Answer }>(q, "select public.platform_billing($1) as r", [org])).r.warnings as Answer);
    expect(warnings.our_failures).toBeGreaterThanOrEqual(1);
    expect(warnings.last_our_code).toBe("secret_key_missing");
    // tried again the next day, still as try 1
    expect(await renew()).toBe(0);
    await backdate(ours);
    expect(await renew()).toBe(1);
    const id = await renewal(1);
    expect(id).not.toBe(ours);
    const job = await claimJob(id);
    await claim(job);
    expect((await record(job, { mode: "charge", ok: true, provider_payment_id: "fake_charge_r4" })).status).toBe("invoice");
    // the invoice provider fails for good: the charge stands and the invoice waits
    expect(await record(job, { mode: "invoice", ok: false, code: "down", final: true })).toEqual({ status: "invoice_failed", code: "down" });
    await finish(job);
    await asAdmin((q) => q("update app.billing_invoices set created_at = now() - interval '2 hours' where request_id = $1", [id]));
    await asAdmin((q) => q("select app.billing_mark_stale()"));
    const again = await claimJob(id);
    expect(await claim(again)).toMatchObject({ mode: "invoice", request_id: id });
    expect(await record(again, { mode: "invoice", ok: true, provider_document_id: "fake_invoice_r4", emailed: true })).toEqual({ status: "issued" });
    await finish(again);
    // queued again once only
    await asAdmin((q) => q("update app.billing_invoices set status = 'pending' where request_id = $1", [id]));
    const jobBefore = await asAdmin(async (q) => (await one<{ j: string }>(q, "select job_id as j from app.billing_requests where id = $1", [id])).j);
    await asAdmin((q) => q("select app.billing_mark_stale()"));
    expect(await asAdmin(async (q) => (await one<{ j: string }>(q, "select job_id as j from app.billing_requests where id = $1", [id])).j)).toBe(jobBefore);
    await asAdmin((q) => q("update app.billing_invoices set status = 'issued' where request_id = $1", [id]));
  });

  it("review 12: a zero-price purchase opens a business closed for non-payment", async () => {
    const free = await asAdmin(async (q) => (await q<{ key: string }>("select key from public.plans where price_monthly_agorot = 0 and price_annual_agorot = 0 limit 1")).rows[0]);
    expect(free).toBeDefined();
    await asAdmin(async (q) => {
      await q("update public.subscriptions set plan_key = $2 where organization_id = $1", [otherOrg, free.key]);
      await q("update public.organizations set status = 'read_only' where id = $1", [otherOrg]);
      await q("insert into app.billing_accounts (organization_id, payment_closed_at) values ($1, now()) on conflict (organization_id) do update set payment_closed_at = now()", [otherOrg]);
    });
    const r = await asUser(otherOwner.id, async (q) =>
      (await one<{ r: Answer }>(q, "select public.billing_quote($1, $2, 'monthly', 1) as r", [otherOrg, free.key])).r,
    );
    expect(r).toMatchObject({ action: "purchase", total_agorot: 0 });
    const applied = await asUser(otherOwner.id, async (q) =>
      (await one<{ r: Answer }>(q, "select public.billing_change_begin($1, $2, $3, 'monthly', $4, 0) as r", [otherOrg, randomUUID(), free.key, r.seats])).r,
    );
    expect(applied.status).toBe("applied");
    expect(await orgStatus(otherOrg)).toBe("active");
  });

  it("review 6: seats follow the plan's max_users; a plan priced per business takes no seat choice", async () => {
    // the other business (one person) is on the free plan now (review 12's test): a seat plan with max_users 2
    const q6 = (planKey: string, seats: number) =>
      asUser(otherOwner.id, async (q) => (await one<{ r: Answer }>(q, "select public.billing_quote($1, $2, 'monthly', $3) as r", [otherOrg, planKey, seats])).r);
    const free = await asAdmin(async (q) => (await one<{ key: string; max: number }>(q, "select p.key, (p.limits ->> 'max_users')::int as max from public.plans p join public.subscriptions s on s.plan_key = p.key where s.organization_id = $1", [otherOrg])));
    expect(free.max).toBeGreaterThanOrEqual(1);
    expect(await q6(free.key, free.max + 1)).toMatchObject({ refused: "billing:seats_max" });
    expect(await hint(asUser(otherOwner.id, (q) => q("select public.billing_change_begin($1, $2, $3, 'monthly', $4, 0)", [otherOrg, randomUUID(), free.key, free.max + 1])))).toBe("billing:seats_max");
    const orgPlan = await asAdmin(async (q) =>
      one<{ key: string; max: number | null }>(q, "select key, (limits ->> 'max_users')::int as max from public.plans where availability = 'available' and price_unit = 'org' order by position limit 1"),
    );
    expect(orgPlan).toBeDefined();
    const r = await q6(orgPlan.key, 9999);
    expect(r).toMatchObject({ seats: orgPlan.max ?? 1 });
  });

  it("a dead job leaves no charge open: the hourly sweep ends it unrecorded", async () => {
    const q = await quote(owner, 5);
    const r = await change(owner, 5, q.total_agorot as number);
    const job = await claimJob(r.request_id as string);
    await asAdmin((q2) => q2("update app.jobs set status = 'dead', lease_id = null, locked_until = null where id = $1", [job.id]));
    expect(await asAdmin(async (q2) => (await one<{ n: number }>(q2, "select app.billing_mark_stale() as n")).n)).toBeGreaterThanOrEqual(1);
    expect(await request(r.request_id as string)).toMatchObject({ status: "unrecorded", code: "job_dead" });
    await asMfaUser(finance.id, (q2) => q2("select public.platform_billing_close($1, 'not_charged', 'לא חויב אצל הספק')", [r.request_id]));
    expect((await request(r.request_id as string)).status).toBe("released");
  });

  it("the webhook: invalid events, unknown requests, once only, and a total rate", async () => {
    expect(await webhook({ type: "token.saved" })).toEqual({ status: "invalid" });
    expect(await webhook({ event_id: `ev_${randomUUID()}`, type: "charge.succeeded", request_id: randomUUID() })).toEqual({ status: "ignored" });
    // a page waiting for the provider: token.saved keeps the method
    const begun = await methodBegin(owner);
    // review 7: a page on another host is never kept
    const elsewhere = await methodBegin(owner);
    expect(await methodRecord(owner, elsewhere.request_id as string, { ok: true, provider_page_id: "fake_page_x", hosted_url: "https://evil.example/pay" })).toEqual({ status: "failed" });
    expect(await request(elsewhere.request_id as string)).toMatchObject({ status: "failed", code: "page_host" });
    // delta review LOW7: an https address with no host is refused too
    for (const url of ["https:///x", "https://:443/x"]) {
      const empty = await methodBegin(owner);
      expect(await methodRecord(owner, empty.request_id as string, { ok: true, provider_page_id: "fake_page_e", hosted_url: url })).toEqual({ status: "failed" });
      expect(await request(empty.request_id as string)).toMatchObject({ status: "failed", code: "page_host" });
    }
    await methodRecord(owner, begun.request_id as string, { ok: true, provider_page_id: "fake_page_w", hosted_url: "https://pay.fake-billing.invalid/p/1" });
    expect(((await summary(owner)).requests as Answer[]).find((x) => x.id === begun.request_id)).toMatchObject({ status: "page_ready", hosted_url: "https://pay.fake-billing.invalid/p/1" });
    // review 8: an invalid body does not use up its event id
    const eventId = `ev_${randomUUID()}`;
    expect(await webhook({ event_id: eventId, type: "token.saved", request_id: begun.request_id, token: { ...token, ciphertext: "plain" } })).toEqual({ status: "invalid" });
    const saved = { event_id: eventId, type: "token.saved", request_id: begun.request_id, token: { ...token, last4: "1111" } };
    expect(await webhook(saved)).toEqual({ status: "recorded" });
    expect((await summary(owner)).method).toMatchObject({ last4: "1111" });
    await asAdmin((q) => q("update app.billing_webhook_minutes set hits = 3000, minute = date_trunc('minute', now())"));
    await asAdmin((q) =>
      q("insert into app.billing_webhook_minutes (slot, minute, hits) values (extract(minute from now())::smallint, date_trunc('minute', now()), 3000) on conflict (slot) do update set hits = 3000, minute = excluded.minute"),
    );
    expect(await webhook({ event_id: `ev_${randomUUID()}`, type: "charge.failed", request_id: randomUUID() })).toEqual({ status: "busy" });
    await asAdmin((q) => q("update app.billing_webhook_minutes set hits = 0"));
    // while the fake switch is off nothing is taken
    await asAdmin((q) => q("update app.settings set value = 'off' where key = 'billing_fake'"));
    expect(await webhook({ event_id: `ev_${randomUUID()}`, type: "charge.failed", request_id: randomUUID() })).toEqual({ status: "ignored" });
    await asAdmin((q) => q("update app.settings set value = 'on' where key = 'billing_fake'"));
  });

  it("RVW-141: only the owner gets the setup page; an old page or a requester no longer owner saves nothing", async () => {
    // room under the five-setups-an-hour cap: finished setups of this business are dated earlier
    await asAdmin((q) =>
      q("update app.billing_requests set created_at = created_at - interval '2 hours' where organization_id = $1 and kind = 'setup' and status not in ('pending', 'page_ready')", [org]),
    );
    const methodBefore = (await summary(owner)).method;
    const pageReady = async (n: string) => {
      const begun = await methodBegin(owner);
      expect(await methodRecord(owner, begun.request_id as string, { ok: true, provider_page_id: `fake_page_${n}`, hosted_url: `https://pay.fake-billing.invalid/p/${n}` })).toEqual({ status: "page_ready" });
      return begun.request_id as string;
    };
    const saved = (id: string) => ({ event_id: `ev_${randomUUID()}`, type: "token.saved", request_id: id, token: bound(id, { ...token, last4: "7777" }) });

    // the admin sees that a setup waits, never its link; the owner gets the link
    const a = await pageReady("rvw141a");
    expect(((await summary(admin)).requests as Answer[]).find((x) => x.id === a)).toMatchObject({ status: "page_ready", hosted_url: null });
    expect(((await summary(owner)).requests as Answer[]).find((x) => x.id === a)).toMatchObject({ hosted_url: "https://pay.fake-billing.invalid/p/rvw141a" });

    // the person who opened the page is no longer an active owner: the token is not kept and the request ends
    await asAdmin((q) => q("update app.billing_requests set requested_by = $2 where id = $1", [a, admin.id]));
    expect(await webhook(saved(a))).toEqual({ status: "ignored" });
    expect(await request(a)).toMatchObject({ status: "failed", code: "requester_not_owner" });

    // a page opened more than an hour ago: refused, ended abandoned
    const b = await pageReady("rvw141b");
    await asAdmin((q) => q("update app.billing_requests set created_at = now() - interval '61 minutes' where id = $1", [b]));
    expect(await webhook(saved(b))).toEqual({ status: "ignored" });
    expect(await request(b)).toMatchObject({ status: "failed", code: "abandoned" });
    expect((await summary(owner)).method).toEqual(methodBefore);

    // the hourly sweep ends an old page nobody finished
    const c = await pageReady("rvw141c");
    await asAdmin((q) => q("update app.billing_requests set created_at = now() - interval '2 hours' where id = $1", [c]));
    await asAdmin((q) => q("select app.billing_mark_stale()"));
    expect(await request(c)).toMatchObject({ status: "failed", code: "abandoned" });

    // a fresh page of the owner is still taken
    const d = await pageReady("rvw141d");
    expect(await webhook(saved(d))).toEqual({ status: "recorded" });
    expect((await summary(owner)).method).toMatchObject({ last4: "7777" });
  });

  it("platform staff read a business's billing at aal2, logged", async () => {
    expect((await pgError(asUser(support.id, (q) => q("select public.platform_billing($1)", [org])))).code).toBe("42501");
    const r = await asMfaUser(support.id, async (q) => (await one<{ r: Answer }>(q, "select public.platform_billing($1) as r", [org])).r);
    expect((r.method as Answer).last4).toBeDefined();
    expect(JSON.stringify(r)).not.toContain(ciphertext);
    expect((await pgError(asMfaUser(support.id, (q) => q("select public.platform_billing_unrecorded()")))).code).toBe("42501");
  });

  it("delta review NEW-1 (b): three business days of failures on our side stop the cycle and alarm staff; the business is never closed", async () => {
    await periodEndsToday(5);
    // the failures below are dated in the past days: the last saved method (a resume) is older than them
    await asAdmin((q) => q("update app.billing_accounts set our_failures_resumed_at = now() - interval '30 days' where organization_id = $1", [org]));
    const alarms = () => asAdmin((q) => count(q, "select 1 from app.platform_log where action = 'billing.our_failure_alarm' and organization_id = $1", [org]));
    const before = await alarms();
    const ago = [3, 2, 0];
    for (let i = 0; i < 3; i += 1) {
      expect(await renew()).toBe(1);
      // delta review M2: a token that does not open is ours too
      const id = await failTry(1, i === 1 ? "token_unreadable" : "secret_key_missing");
      if (ago[i] > 0) await asAdmin((q) => q("update app.billing_requests set finished_at = now() - make_interval(days => $2) where id = $1", [id, ago[i]]));
    }
    expect(await alarms()).toBe(before + 1);
    expect(await orgStatus()).toBe("active");
    await asAdmin((q) => q("update app.billing_requests set finished_at = finished_at - interval '1 day' where organization_id = $1 and purpose = 'renewal' and finished_at > now() - interval '1 hour'", [org]));
    expect(await renew()).toBe(0);
    const w = await asMfaUser(support.id, async (q) => (await one<{ r: Answer }>(q, "select public.platform_billing($1) as r", [org])).r.warnings as Answer);
    expect(w.our_failure_alarm).toBe(true);
    // delta review M1: finance staff resume the cycle (support may not; aal2 needed); the warning goes, the cycle is tried again
    expect((await pgError(asMfaUser(support.id, (q) => q("select public.platform_billing_resume($1)", [org])))).code).toBe("42501");
    expect((await pgError(asUser(finance.id, (q) => q("select public.platform_billing_resume($1)", [org])))).code).toBe("42501");
    expect(await asMfaUser(finance.id, async (q) => (await one<{ r: Answer }>(q, "select public.platform_billing_resume($1) as r", [org])).r)).toEqual({ status: "resumed" });
    expect(await asAdmin((q) => count(q, "select 1 from app.platform_log where action = 'billing.resume' and organization_id = $1", [org]))).toBe(1);
    const after = await asMfaUser(support.id, async (q) => (await one<{ r: Answer }>(q, "select public.platform_billing($1) as r", [org])).r.warnings as Answer);
    expect(after.our_failure_alarm).toBe(false);
    expect(await renew()).toBe(1);
    // a fourth failure on our side after the resume alarms nothing yet, and the business stays open
    await failTry(1, "secret_key_missing");
    expect(await alarms()).toBe(before + 1);
    expect(await orgStatus()).toBe("active");
  });

  it("delta review NEW-2: an unclear try closed as not charged counts only when it was the customer's", async () => {
    await periodEndsToday(6);
    const notice = () => notices("החיוב החודשי של המנוי לא עבר");
    const n0 = await notice();
    for (const code of ["changed", "secret_key_missing", "requester_gone"]) {
      expect(await renew()).toBe(1);
      const id = await renewal(1);
      await asAdmin((q) => q("update app.billing_requests set status = 'unrecorded', error_code = $2, finished_at = now() where id = $1", [id, code]));
      await asMfaUser(finance.id, (q) => q("select public.platform_billing_close($1, 'not_charged', 'לא חויב')", [id]));
      expect(await notice()).toBe(n0);
      await backdate(id);
    }
    // still try 1: none of them counted
    expect(await renew()).toBe(1);
    expect(await asAdmin(async (q) => (await one<{ a: number }>(q, "select attempt as a from app.billing_requests where organization_id = $1 and purpose = 'renewal' and status = 'pending'", [org])).a)).toBe(1);
    await asAdmin((q) => q("update app.billing_requests set status = 'released', error_code = 'test_done', closed_at = now() where organization_id = $1 and purpose = 'renewal' and status = 'pending'", [org]));
  });

  it("delta review LOW6 / LOW12: a renewal never charges fewer seats than in use; a zero total reopens only on a free plan", async () => {
    const u = await createUser("bil-seats");
    const o = await createOrg(u.id, "עסק עם משתמשים רבים");
    await addMember(o, u.id, "member", "bil-seats-a");
    await addMember(o, u.id, "member", "bil-seats-b");
    const free = await asAdmin(async (q) => one<{ key: string; max: number }>(q, "select key, (limits ->> 'max_users')::int as max from public.plans where price_monthly_agorot = 0 and price_annual_agorot = 0 and jsonb_typeof(limits -> 'max_users') = 'number' limit 1"));
    expect(free.max).toBeLessThan(3);
    await asAdmin(async (q) => {
      await q("update public.subscriptions set plan_key = $2, status = 'active', provider = 'fake', seats = 2, current_period_start = now() - interval '35 days', current_period_end = now() - interval '5 days' where organization_id = $1", [o, free.key]);
      await q("update public.organizations set status = 'active' where id = $1", [o]);
      await q("insert into app.billing_accounts (organization_id, provider, token_ciphertext, token_ref, card_last4, card_exp_month, card_exp_year, token_set_at) values ($1, 'fake', $2, gen_random_uuid(), '4242', 12, 2030, now())", [o, ciphertext]);
    });
    await renew();
    expect(await asAdmin(async (q) => (await one<{ n: number }>(q, "select seats as n from app.billing_requests where organization_id = $1 and purpose = 'renewal'", [o])).n)).toBe(3);
    expect(await asAdmin((q) => count(q, "select 1 from app.platform_log where action = 'billing.seats_over_max' and organization_id = $1", [o]))).toBeGreaterThanOrEqual(1);
    // LOW12: closed because of payment; a zero-cost seat change on a paid plan does not reopen, a free plan does
    await asAdmin(async (q) => {
      await q("update public.organizations set status = 'read_only' where id = $1", [o]);
      await q("update app.billing_accounts set payment_closed_at = now() where organization_id = $1", [o]);
    });
    const applyZero = (planKey: string, purpose: string) =>
      asAdmin(async (q) => {
        const r = await one<{ id: string }>(
          q,
          `insert into app.billing_requests (organization_id, kind, purpose, status, plan_key, billing_cycle, seats, period_start, period_end, net_agorot, vat_rate_bp, vat_agorot, total_agorot, finished_at)
           values ($1, 'charge', $3, 'paid', $2, 'monthly', 3, current_date, current_date + 30, 0, 1800, 0, 0, now()) returning id`,
          [o, planKey, purpose],
        );
        await q("select app.billing_apply_paid(r) from app.billing_requests r where r.id = $1", [r.id]);
      });
    await applyZero(plan.key, "seats");
    expect(await orgStatus(o)).toBe("read_only");
    await applyZero(free.key, "purchase");
    expect(await orgStatus(o)).toBe("active");
  });

  it("delta review: a newly saved method resumes a cycle stopped by our failures; the secret is trimmed on both sides", async () => {
    await periodEndsToday(7);
    // the failures below are dated in the past days: the last saved method (a resume) is older than them
    await asAdmin((q) => q("update app.billing_accounts set our_failures_resumed_at = now() - interval '30 days' where organization_id = $1", [org]));
    const ago = [3, 2, 0];
    for (let i = 0; i < 3; i += 1) {
      expect(await renew()).toBe(1);
      const id = await failTry(1, "token_unreadable");
      if (ago[i] > 0) await asAdmin((q) => q("update app.billing_requests set finished_at = now() - make_interval(days => $2) where id = $1", [id, ago[i]]));
    }
    await asAdmin((q) => q("update app.billing_requests set finished_at = finished_at - interval '1 day' where organization_id = $1 and purpose = 'renewal' and finished_at > now() - interval '1 hour'", [org]));
    expect(await renew()).toBe(0);
    const w = await asMfaUser(support.id, async (q) => (await one<{ r: Answer }>(q, "select public.platform_billing($1) as r", [org])).r.warnings as Answer);
    expect(w).toMatchObject({ our_failure_alarm: true, last_our_code: "token_unreadable" });
    // the database holds the secret with spaces around it: a token bound with the trimmed secret is still taken
    await asAdmin((q) => q("update app.settings set value = $1 where key = 'billing_method_signing_secret'", [`  ${SERVER_SECRET}\n`]));
    await asAdmin((q) => q("update app.billing_requests set created_at = now() - interval '2 hours' where organization_id = $1 and kind = 'setup'", [org]));
    const begun = await methodBegin(owner);
    expect(await methodRecord(owner, begun.request_id as string, { ok: true, provider_page_id: "fake_page_new", token: bound(begun.request_id as string) })).toEqual({ status: "saved" });
    await asAdmin((q) => q("update app.settings set value = $1 where key = 'billing_method_signing_secret'", [SERVER_SECRET]));
    // owner (464) ב: only billing_method_signing_secret binds: a secret under 32 characters binds nothing, and push_dispatch_secret
    // holding the very value binds nothing either
    await asAdmin(async (q) => {
      const id = randomUUID();
      const short = SERVER_SECRET.slice(0, 31);
      const shortBound = { ...token, binding: createHmac("sha256", short).update(`mexuz-billing-token|${id}|${token.ciphertext}|${token.last4}|${token.exp_month}|${token.exp_year}`, "utf8").digest("hex") };
      expect((await one<{ v: boolean }>(q, "select app.billing_token_bound($1, $2) as v", [id, JSON.stringify(bound(id))])).v).toBe(true);
      await q("update app.settings set value = $1 where key = 'billing_method_signing_secret'", [short]);
      expect((await one<{ v: boolean }>(q, "select app.billing_token_bound($1, $2) as v", [id, JSON.stringify(shortBound)])).v).toBe(false);
      const priorPush = (await q<{ v: string }>("select value as v from app.settings where key = 'push_dispatch_secret'")).rows[0]?.v ?? null;
      try {
        await q("delete from app.settings where key = 'billing_method_signing_secret'");
        await q("insert into app.settings (key, value) values ('push_dispatch_secret', $1) on conflict (key) do update set value = excluded.value", [SERVER_SECRET]);
        expect((await one<{ v: boolean }>(q, "select app.billing_token_bound($1, $2) as v", [id, JSON.stringify(bound(id))])).v).toBe(false);
      } finally {
        if (priorPush === null) await q("delete from app.settings where key = 'push_dispatch_secret'");
        else await q("update app.settings set value = $1 where key = 'push_dispatch_secret'", [priorPush]);
        await q("insert into app.settings (key, value) values ('billing_method_signing_secret', $1) on conflict (key) do update set value = excluded.value", [SERVER_SECRET]);
      }
    });
    // the cycle is tried again by itself
    expect(await renew()).toBe(1);
    await failTry(1, "secret_key_missing");
  });

  it("review 2: businesses that cannot be renewed never fill the scan's window", async () => {
    await periodEndsToday(4);
    for (let k = 0; k < 3; k += 1) {
      const u = await createUser(`bil-stuck-${k}`);
      const o = await createOrg(u.id, `עסק תקוע ${k}`);
      await asAdmin(async (q) => {
        await q("update public.subscriptions set status = 'active', provider = 'fake', current_period_start = now() - interval '40 days', current_period_end = now() - interval '10 days' where organization_id = $1", [o]);
        await q("update public.organizations set status = 'active' where id = $1", [o]);
        await q(
          "insert into app.billing_accounts (organization_id, provider, token_ciphertext, token_ref, card_last4, card_exp_month, card_exp_year, token_set_at) values ($1, 'fake', $2, gen_random_uuid(), '4242', 12, 2030, now())",
          [o, ciphertext],
        );
        if (k < 2) {
          // suspended by staff's hand
          await q("update public.organizations set status = 'suspended' where id = $1", [o]);
          await q("select app.log_platform('organization.status', $1, '{}'::jsonb)", [o]);
        } else {
          // its cycle had its 3 tries
          for (let a = 1; a <= 3; a += 1) {
            await q(
              `insert into app.billing_requests (organization_id, kind, purpose, attempt, status, error_code, plan_key, billing_cycle, seats, period_start, period_end, net_agorot, vat_rate_bp, vat_agorot, total_agorot, provider, finished_at)
               values ($1, 'charge', 'renewal', $2, 'failed', 'card_declined', $3, 'monthly', 1, app.billing_day_of($1, now() - interval '10 days'), app.billing_day_of($1, now() - interval '10 days') + 30, 100, 1800, 18, 118, 'fake', now() - interval '2 days')`,
              [o, a, plan.key],
            );
          }
        }
      });
    }
    expect(await asAdmin(async (q) => (await one<{ n: number }>(q, "select app.queue_billing_renewals(2) as n")).n)).toBe(1);
    expect(await renewal(1)).toBeDefined();
    expect(await asAdmin((q) => count(q, "select 1 from app.billing_requests r join public.organizations o on o.id = r.organization_id where o.name like 'עסק תקוע%' and r.status = 'pending'"))).toBe(0);
  });

  it("the reviewed functions are the pinned ones", async () => {
    const rows = await asAdmin((q) =>
      q<{ f: string; md5: string }>(
        `select n.nspname || '.' || p.proname as f, md5(replace(pg_get_functiondef(p.oid), chr(13), '')) as md5
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname || '.' || p.proname = any($1::text[])`,
        [Object.keys(REVIEWED_MD5)],
      ),
    );
    expect(Object.fromEntries(rows.rows.map((r) => [r.f, r.md5]))).toEqual(REVIEWED_MD5);
  });
});

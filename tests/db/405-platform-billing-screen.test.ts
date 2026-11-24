import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asAnon, asMfaUser, asUser, closePool, count, createOrg, createUser, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = Record<string, unknown>;
type Listing = { items: Answer[]; more: boolean; counts?: Answer };

const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];

// ADM-02: the platform billing screen. Three read-only platform functions over app.billing_* (BIL-02..BIL-07): finance and
// the platform owner only, aal2, logged; nothing secret (token, binding, card, hosted page, provider ids, keys, tax id).
describe("platform billing screen (ADM-02)", () => {
  let finance: U, support: U, readonly: U, platformOwner: U, stranger: U, ownerA: U, ownerB: U;
  let orgA: string, orgB: string;
  let planKey: string;
  let unrecordedId: string, failedOursId: string, failedCustomerId: string, paidId: string;
  const invoiceA = 900000 + Math.floor(Math.random() * 50000);
  const invoiceB = invoiceA + 1;
  const ciphertext = `ps1.1.${"q".repeat(16)}.${"w".repeat(40)}.${"e".repeat(22)}`;
  const tokenRef = randomUUID();
  const idempotency = randomUUID();
  const hosted = `https://pay.fake-billing.invalid/p/${randomUUID()}`;
  const providerPayment = `fake_charge_${randomUUID().slice(0, 8)}`;
  const providerDocument = `fake_doc_${randomUUID().slice(0, 8)}`;
  const taxId = "514999888";

  const call = (u: U, sql: string, params: unknown[] = []) =>
    asMfaUser(u.id, async (q) => (await one<{ r: Listing }>(q, `select ${sql} as r`, params)).r);
  const requests = (u: U, status: string | null = null, org: string | null = null) =>
    call(u, "public.platform_billing_requests($1, null, $2)", [status, org]);
  const invoices = (u: U, status: string | null = null, org: string | null = null) => call(u, "public.platform_billing_invoices($1, $2)", [status, org]);
  const businesses = (u: U, state: string | null = null) => call(u, "public.platform_billing_businesses($1, 500)", [state]);

  beforeAll(async () => {
    finance = await createUser("adm02-finance");
    support = await createUser("adm02-support");
    readonly = await createUser("adm02-readonly");
    platformOwner = await createUser("adm02-powner");
    stranger = await createUser("adm02-stranger");
    ownerA = await createUser("adm02-owner-a");
    ownerB = await createUser("adm02-owner-b");
    orgA = await createOrg(ownerA.id, "עסק חיובים א");
    orgB = await createOrg(ownerB.id, "עסק חיובים ב");
    await asAdmin(async (q) => {
      for (const [u, role] of [[finance, "finance"], [support, "support"], [readonly, "readonly"], [platformOwner, "owner"]] as const) {
        await q("insert into app.platform_staff (user_id, role) values ($1, $2) on conflict (user_id) do update set role = excluded.role", [u.id, role]);
      }
      planKey = (await one<{ k: string }>(q, "select key as k from public.plans order by position limit 1")).k;
      // business A: a saved method whose card expired, closed by billing, an unrecorded charge, failed tries (ours and the customer's)
      await q(
        `insert into app.billing_accounts (organization_id, provider, token_ciphertext, token_ref, card_last4, card_exp_month, card_exp_year, token_set_at, payment_closed_at)
         values ($1, 'fake', $2, $3, '7319', 1, 2020, now(), now())`,
        [orgA, ciphertext, tokenRef],
      );
      const charge = async (org: string, purpose: string, status: string, code: string | null, attempt = 1, key: string | null = null) =>
        (
          await one<{ id: string }>(
            q,
            `insert into app.billing_requests (organization_id, kind, purpose, attempt, status, plan_key, billing_cycle, seats, period_start, period_end,
               net_agorot, vat_rate_bp, vat_agorot, total_agorot, provider, hosted_url, provider_payment_id, error_code, idempotency_key, finished_at)
             values ($1, 'charge', $2, $3, $4, $5, 'monthly', 2, current_date - 400, current_date - 370, 10000, 1800, 1800, 11800, 'fake', $6, $7, $8, $9, now())
             returning id`,
            [org, purpose, attempt, status, planKey, hosted, providerPayment, code, key],
          )
        ).id;
      unrecordedId = await charge(orgA, "purchase", "unrecorded", "timeout", 1, idempotency);
      failedOursId = await charge(orgA, "renewal", "failed", "token_unreadable", 1);
      failedCustomerId = await charge(orgA, "renewal", "failed", "declined", 2);
      // business B: a paid charge with its issued invoice (with the tax id printed on it); a pending invoice of A
      paidId = await charge(orgB, "purchase", "paid", null);
      await q(
        `insert into app.billing_invoices (organization_id, request_id, number, issued_on, business_name, business_tax_id, description,
           net_agorot, vat_rate_bp, vat_agorot, total_agorot, status, provider, provider_document_id, emailed_at, issued_at)
         values ($1, $2, $3, current_date, 'עסק חיובים ב', $4, 'מנוי Mexuz', 10000, 1800, 1800, 11800, 'issued', 'fake', $5, now(), now())`,
        [orgB, paidId, invoiceB, taxId, providerDocument],
      );
      await q(
        `insert into app.billing_invoices (organization_id, request_id, number, issued_on, business_name, description,
           net_agorot, vat_rate_bp, vat_agorot, total_agorot, status)
         values ($1, $2, $3, current_date, 'עסק חיובים א', 'מנוי Mexuz', 5000, 1800, 900, 5900, 'pending')`,
        [orgA, randomUUID(), invoiceA],
      );
    });
  });

  afterAll(async () => {
    await asAdmin((q) => q("delete from app.platform_staff where user_id = any($1::uuid[])", [[finance.id, support.id, readonly.id, platformOwner.id]]));
  });

  it("only finance and the platform owner read, and only at aal2", async () => {
    for (const fn of ["public.platform_billing_requests()", "public.platform_billing_invoices()", "public.platform_billing_businesses()"]) {
      for (const u of [stranger, ownerA, support, readonly]) {
        expect((await pgError(asMfaUser(u.id, (q) => q(`select ${fn}`)))).code).toBe("42501");
      }
      expect((await pgError(asUser(finance.id, (q) => q(`select ${fn}`)))).code).toBe("42501");
      expect((await pgError(asUser(platformOwner.id, (q) => q(`select ${fn}`)))).code).toBe("42501");
      expect((await pgError(asAnon((q) => q(`select ${fn}`)))).code).toBe("42501");
      await asMfaUser(finance.id, (q) => q(`select ${fn}`));
      await asMfaUser(platformOwner.id, (q) => q(`select ${fn}`));
    }
    const grants = await asAdmin((q) =>
      q<{ f: string; anon: boolean; pub: boolean; auth: boolean }>(
        `select p.proname as f, has_function_privilege('anon', p.oid, 'execute') as anon,
                has_function_privilege('public', p.oid, 'execute') as pub,
                has_function_privilege('authenticated', p.oid, 'execute') as auth
           from pg_proc p where p.pronamespace = 'public'::regnamespace
            and p.proname in ('platform_billing_requests', 'platform_billing_invoices', 'platform_billing_businesses')`,
      ),
    );
    expect(grants.rows).toHaveLength(3);
    for (const g of grants.rows) expect([g.anon, g.pub, g.auth]).toEqual([false, false, true]);
  });

  it("charges: filters by state, purpose and business, counts, failures by side", async () => {
    const all = await requests(finance, null, orgA);
    expect(all.items.map((r) => r.id).sort()).toEqual([unrecordedId, failedOursId, failedCustomerId].sort());
    expect(all.counts).toMatchObject({ total: 3, unrecorded: 1, failed: 2, failed_ours: 1, paid: 0 });
    expect(all.items.find((r) => r.id === failedOursId)).toMatchObject({
      our_side: true,
      purpose: "renewal",
      status: "failed",
      business: "עסק חיובים א",
      total_agorot: 11800,
    });
    expect(all.items.find((r) => r.id === failedCustomerId)?.our_side).toBe(false);

    const waiting = await requests(finance, "unrecorded");
    expect(waiting.items.every((r) => r.status === "unrecorded")).toBe(true);
    expect(waiting.items.some((r) => r.id === unrecordedId)).toBe(true);
    expect(waiting.items.some((r) => r.organization_id === orgB)).toBe(false);

    expect((await requests(platformOwner, null, orgB)).items.map((r) => r.id)).toEqual([paidId]);

    const limited = await call(finance, "public.platform_billing_requests(null, null, $1, 1)", [orgA]);
    expect(limited.items).toHaveLength(1);
    expect(limited.more).toBe(true);
    expect((await call(finance, "public.platform_billing_requests(null, 'renewal', $1)", [orgA])).items).toHaveLength(2);

    expect((await pgError(asMfaUser(finance.id, (q) => q("select public.platform_billing_requests('refunded')")))).code).toBe("22023");
    expect((await pgError(asMfaUser(finance.id, (q) => q("select public.platform_billing_requests(null, 'refund')")))).code).toBe("22023");
  });

  it("invoices: Mexuz's own, by state and business", async () => {
    const a = await invoices(finance, null, orgA);
    expect(a.items.map((i) => i.number)).toEqual([invoiceA]);
    expect(a.counts).toMatchObject({ total: 1, pending: 1, issued: 0, total_agorot: 5900 });
    const issued = await invoices(finance, "issued");
    expect(issued.items.every((i) => i.status === "issued")).toBe(true);
    expect(issued.items.find((i) => i.number === invoiceB)).toMatchObject({
      organization_id: orgB,
      business_exists: true,
      purpose: "purchase",
      emailed: true,
      total_agorot: 11800,
    });
    expect((await pgError(asMfaUser(finance.id, (q) => q("select public.platform_billing_invoices('void')")))).code).toBe("22023");
  });

  it("businesses: each one's billing state, filtered", async () => {
    const all = await businesses(finance);
    const a = all.items.find((x) => x.organization_id === orgA);
    expect(a).toMatchObject({ business: "עסק חיובים א", has_method: true, method_expired: true, open_charge: "unrecorded", invoices_pending: 1 });
    expect(a?.payment_closed_at).not.toBeNull();
    const b = all.items.find((x) => x.organization_id === orgB);
    expect(b).toMatchObject({ has_method: false, open_charge: null, invoices_pending: 0, payment_closed_at: null });
    expect(b?.last_paid_at).not.toBeNull();

    const attention = await businesses(finance, "attention");
    expect(attention.items.some((x) => x.organization_id === orgA)).toBe(true);
    expect(attention.items.some((x) => x.organization_id === orgB)).toBe(false);
    expect((await businesses(finance, "unrecorded")).items.some((x) => x.organization_id === orgA)).toBe(true);
    expect((await businesses(finance, "payment_closed")).items.some((x) => x.organization_id === orgA)).toBe(true);
    const noMethod = await businesses(finance, "no_method");
    expect(noMethod.items.some((x) => x.organization_id === orgB)).toBe(true);
    expect(noMethod.items.some((x) => x.organization_id === orgA)).toBe(false);
    expect((await pgError(asMfaUser(finance.id, (q) => q("select public.platform_billing_businesses('secret')")))).code).toBe("22023");
  });

  it("nothing secret is answered", async () => {
    const answers = JSON.stringify([await requests(finance), await requests(finance, null, orgA), await invoices(finance), await businesses(finance)]);
    for (const secret of [ciphertext, tokenRef, idempotency, hosted, providerPayment, providerDocument, taxId, '"7319"', '"last4"', "token_ciphertext", "hosted_url", "binding", "card_last4", "card_exp"]) {
      expect(answers).not.toContain(secret);
    }
  });

  it("every read is logged with ids and filter codes only; a refused read is not", async () => {
    const before = await asAdmin((q) => count(q, "select 1 from app.platform_log where actor_id = $1", [finance.id]));
    await requests(finance, "unrecorded", orgA);
    await invoices(finance, "pending");
    await businesses(finance, "attention");
    expect(await asAdmin((q) => count(q, "select 1 from app.platform_log where actor_id = $1", [finance.id]))).toBe(before + 3);
    const rows = await asAdmin((q) =>
      q<{ action: string; organization_id: string | null; details: Answer }>(
        "select action, organization_id, details from app.platform_log where actor_id = $1 order by id desc limit 3",
        [finance.id],
      ),
    );
    expect(rows.rows.map((r) => r.action)).toEqual(["billing.businesses_read", "billing.invoices_read", "billing.requests_read"]);
    expect(rows.rows[2]).toMatchObject({ organization_id: orgA, details: { status: "unrecorded" } });
    expect(rows.rows[1].details).toEqual({ status: "pending" });
    expect(rows.rows[0].details).toEqual({ state: "attention" });
    await pgError(asMfaUser(support.id, (q) => q("select public.platform_billing_requests()")));
    expect(await asAdmin((q) => count(q, "select 1 from app.platform_log where actor_id = $1", [support.id]))).toBe(0);
  });
});

// DOC-06: the Morning (Green Invoice) adapter against CONSTRUCTED answers (tests/unit/fixtures/morning/responses.json, written
// from Morning's public description, not captured). No real key and no network: every call goes to a fetch stub.

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it } from "vitest";

import { encryptSecret, parseSecretKey } from "@/features/integrations/crypto";
import { createInvoiceIssueHandler } from "@/features/invoicing/issue-handler";
import { createInvoiceDocumentsHandler } from "@/features/invoicing/pull-handler";
import { clearMorningTokens, createMorningInvoiceProvider, forgetMorningToken, morningTokenCount } from "@/features/invoicing/providers/morning";
import { issueEndedText } from "@/features/invoicing/issue";
import { MORNING_CHEQUE_ACCOUNT, MORNING_PAYMENT_OTHER } from "@/features/invoicing/morning-texts";
import { ISRAELI_BANKS } from "@/features/payments/cheques";
import { CHEQUE_BANK_VALUE, chequeBankValue, morningBankName, clientAdoptable, documentVatType, existingClientId, morningAccountRef, morningChequeAccountMissing, morningSendsPaymentMethod, parseDocument, paymentRows, requestRefKind, requestRefMatch, requestRefOf, safePathId, shortRequestRef, tokenUrl } from "@/features/invoicing/providers/morning-api";
import { MORNING_PRODUCTION_BASE, MORNING_SANDBOX_BASE, morningBase } from "@/features/invoicing/providers/morning-env";
import { invoiceProviderFor, invoiceProviderName, invoiceProviderPerBusiness } from "@/features/invoicing/providers/select";
import { invoiceKeyPlain, invoiceProviderSourceFor, invoiceSecretContext } from "@/features/invoicing/providers/source-server";
import type { DocumentMatch, IssueRequest } from "@/features/invoicing/providers/types";
import type { ClaimedJob } from "@/features/jobs/registry";

import R from "./fixtures/morning/responses.json";
import REF_KINDS from "./fixtures/request-ref-kinds.json";

const BASE = MORNING_SANDBOX_BASE;
const TOKEN_URL = "https://api.sandbox.morning.dev/idp/v1/oauth/token";
const CREDS = { id: "key-id-constructed", secret: "key-secret-constructed-XYZ" };
const ACCOUNT = morningAccountRef("sandbox", R.business.id);
const ORG = "11111111-1111-4111-8111-111111111111";
const REQ = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

type Call = { method: string; url: string; headers: Record<string, string>; body: unknown };
type Route = (call: Call) => { status: number; json?: unknown } | undefined;

function stub(...routes: Route[]) {
  const calls: Call[] = [];
  const fetchStub = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = {
      method: init?.method ?? "GET",
      url: String(input),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    for (const route of routes) {
      const answer = route(call);
      if (answer) return new Response(answer.json === undefined ? "" : JSON.stringify(answer.json), { status: answer.status });
    }
    return new Response(JSON.stringify({ errorCode: 404 }), { status: 404 });
  }) as typeof fetch;
  return { calls, fetch: fetchStub };
}

const on = (method: string, path: string, status: number, json?: unknown): Route => (call) =>
  call.method === method && (call.url === path || call.url === `${BASE}${path}`) ? { status, json } : undefined;
const auth = [on("POST", TOKEN_URL, 200, R.token), on("GET", "/businesses/me", 200, R.business)];
const emptySearch = on("POST", "/documents/search", 200, { items: [], page: 1, pages: 1, total: 0 });

function provider(fetchStub: typeof fetch, options: { expected?: string | null; now?: () => number; cacheKey?: string } = {}) {
  return createMorningInvoiceProvider({
    base: BASE,
    environment: "sandbox",
    credentials: CREDS,
    expectedAccountRef: options.expected === undefined ? ACCOUNT : options.expected,
    cacheKey: options.cacheKey ?? "test-cache",
    fetch: fetchStub,
    now: options.now,
  });
}

const issue = (over: Partial<IssueRequest> = {}): IssueRequest => ({
  idempotencyKey: REQ,
  type: "tax_invoice",
  date: "2026-11-20",
  dueDate: "2026-12-20",
  locale: "he",
  sendEmail: false,
  customer: { externalRef: "contact:11111111-1111-4111-8111-111111111111", name: "לקוח לדוגמה", taxId: "514780123", address: null, email: "a@example.com", isBusiness: true },
  providerCustomerId: R.client.id,
  lines: [{ description: "שירות", quantity: 2, unitPriceAgorot: 5000, discountAgorot: 0, vatExempt: false }],
  totals: { netAgorot: 10000, vatAgorot: 1800, totalAgorot: 11800, rateBp: 1800, pricesIncludeVat: false },
  ...over,
});

// owner (477) ג: what the request's tax invoice would be at Morning (issue()'s document), from the claim's `match`
const MATCH: DocumentMatch = {
  type: "tax_invoice",
  date: "2026-11-20",
  totalAgorot: 11800,
  customerRef: "contact:11111111-1111-4111-8111-111111111111",
  keptClientId: R.client.id,
  originalProviderDocumentId: null,
  recordedIds: [],
};

beforeEach(() => clearMorningTokens());

describe("DOC-06: Morning's environment (sandbox only for now)", () => {
  it("defaults to the sandbox and refuses production, another base and the old host", () => {
    expect(morningBase({})).toEqual({ ok: true, environment: "sandbox", base: BASE });
    expect(morningBase({ MORNING_ENVIRONMENT: "sandbox", MORNING_API_BASE: `${BASE}/` })).toMatchObject({ ok: true });
    expect(morningBase({ MORNING_ENVIRONMENT: "production" })).toEqual({ ok: false, code: "production_refused" });
    expect(morningBase({ MORNING_ENVIRONMENT: "prod" })).toEqual({ ok: false, code: "environment_unknown" });
    expect(morningBase({ MORNING_API_BASE: "https://api.greeninvoice.co.il/api/v1" })).toEqual({ ok: false, code: "base_refused" });
    expect(morningBase({ MORNING_API_BASE: "https://www.greeninvoice.co.il/api" })).toEqual({ ok: false, code: "base_refused" });
  });

  it("is offered per business: a name for the screens, never a shared provider", () => {
    expect(invoiceProviderName({ INVOICE_PROVIDER: "morning" })).toBe("morning");
    expect(invoiceProviderPerBusiness({ INVOICE_PROVIDER: "morning" })).toBe(true);
    expect(invoiceProviderFor({ INVOICE_PROVIDER: "morning" })).toBeNull();
    // unlike the fake, it may run on a production deployment, but only against the sandbox
    expect(invoiceProviderName({ INVOICE_PROVIDER: "morning", VERCEL_ENV: "production" })).toBe("morning");
    expect(invoiceProviderName({ INVOICE_PROVIDER: "morning", MORNING_ENVIRONMENT: "production" })).toBeNull();
    expect(invoiceProviderSourceFor({ INVOICE_PROVIDER: "morning", MORNING_ENVIRONMENT: "production" }, [])).toBeNull();
  });
});

describe("DOC-06: the token (OAuth 2.0 client credentials)", () => {
  it("the token endpoint is on Morning's own OAuth domain, one per environment, never on the API host", () => {
    expect(tokenUrl(MORNING_SANDBOX_BASE)).toBe("https://api.sandbox.morning.dev/idp/v1/oauth/token");
    expect(tokenUrl(`${MORNING_SANDBOX_BASE}/`)).toBe("https://api.sandbox.morning.dev/idp/v1/oauth/token");
    expect(tokenUrl(MORNING_PRODUCTION_BASE)).toBe("https://api.morning.co/idp/v1/oauth/token");
    expect(MORNING_SANDBOX_BASE).toBe("https://sandbox.d.greeninvoice.co.il/api/v1");
    expect(MORNING_PRODUCTION_BASE).toBe("https://api.greeninvoice.co.il/api/v1");
    expect(() => tokenUrl("https://evil.example/api/v1")).toThrow();
    expect(() => tokenUrl("https://sandbox.d.greeninvoice.co.il/api/v2")).toThrow();
  });

  it("asks /idp/v1/oauth/token with the key as JSON, then sends Bearer; the secret goes nowhere else", async () => {
    const s = stub(...auth, emptySearch);
    expect(await provider(s.fetch).findDocument(REQ, { match: MATCH })).toEqual({ ok: false, kind: "refused", code: "not_found" });
    expect(s.calls[0]).toMatchObject({ method: "POST", url: TOKEN_URL, body: { grant_type: "client_credentials", client_id: CREDS.id, client_secret: CREDS.secret } });
    for (const call of s.calls.slice(1)) {
      expect(call.headers.Authorization).toBe(`Bearer ${R.token.access_token}`);
      expect(JSON.stringify(call)).not.toContain(CREDS.secret);
    }
    expect(s.calls.some((c) => c.url.includes("/account/token") || c.url.includes("www.greeninvoice"))).toBe(false);
  });

  it("keeps the token in memory per connection, less than its life", async () => {
    let now = 1_800_000_000_000;
    const s = stub(...auth, emptySearch);
    const p = provider(s.fetch, { now: () => now });
    await p.findDocument(REQ);
    await p.findDocument(REQ);
    expect(s.calls.filter((c) => c.url === TOKEN_URL)).toHaveLength(1);
    expect(morningTokenCount()).toBe(1);
    now += 56 * 60 * 1000; // past the hour less 5 minutes
    await p.findDocument(REQ);
    expect(s.calls.filter((c) => c.url === TOKEN_URL)).toHaveLength(2);
  });

  it("a refused key is an auth failure (DOC-16's auth:<code>)", async () => {
    const s = stub(on("POST", TOKEN_URL, 401, R.error));
    expect(await provider(s.fetch).checkConnection()).toEqual({ ok: false, kind: "auth", code: "key_refused" });
  });

  it("a 401 on a call drops the token and tries once with a new one", async () => {
    let first = true;
    const s = stub(...auth, (call) => {
      if (call.method === "POST" && call.url === `${BASE}/documents/search`) {
        if (first) return (first = false), { status: 401, json: R.error };
        return { status: 200, json: { items: [], page: 1, pages: 1 } };
      }
    });
    expect(await provider(s.fetch).findDocument(REQ, { match: MATCH })).toMatchObject({ code: "not_found" });
    expect(s.calls.filter((c) => c.url === TOKEN_URL)).toHaveLength(2);
  });

  it("binds the key to one Morning business: another account reads and issues nothing", async () => {
    const s = stub(on("POST", TOKEN_URL, 200, R.token), on("GET", "/businesses/me", 200, R.otherBusiness));
    const p = provider(s.fetch);
    expect(await p.issueDocument(issue())).toEqual({ ok: false, kind: "auth", code: "account_mismatch" });
    expect(await p.listDocuments({ from: "2026-01-01", to: "2026-12-31", cursor: null, pageSize: 100 })).toMatchObject({ code: "account_mismatch" });
    expect(s.calls.some((c) => c.url.startsWith(`${BASE}/documents`))).toBe(false);
    // connecting learns the account instead
    expect(await provider(s.fetch, { expected: null, cacheKey: "c2" }).account()).toEqual({ ok: true, accountRef: morningAccountRef("sandbox", R.otherBusiness.id) });
    // review M2: the environment is part of the ref
    expect(morningAccountRef("production", R.business.id)).not.toBe(ACCOUNT);
  });
});

describe("DOC-06: issuing (DOC-09: look the request up before issuing)", () => {
  it("issues a tax invoice once: search that day, then POST /documents with nothing of our request on it (owner (477) ג)", async () => {
    const s = stub(...auth, emptySearch, on("POST", "/documents", 200, R.taxInvoice));
    const answer = await provider(s.fetch).issueDocument(issue());
    expect(answer).toMatchObject({ ok: true, document: { providerDocumentId: "doc-constructed-0001", number: "10042", type: "tax_invoice", allocation: { status: "allocated", number: "123456789" } } });
    const search = s.calls.find((c) => c.url.endsWith("/documents/search"));
    expect(search?.body).toMatchObject({ fromDate: "2026-11-19", toDate: "2026-11-21" });
    const post = s.calls.find((c) => c.method === "POST" && c.url === `${BASE}/documents`);
    expect(post?.body).toMatchObject({
      type: 305,
      date: "2026-11-20",
      dueDate: "2026-12-20",
      lang: "he",
      currency: "ILS",
      attachment: false,
      client: { id: R.client.id, emails: [] },
      income: [{ description: "שירות", quantity: 2, price: 50, vatType: 0 }],
    });
    expect((post?.body as Record<string, unknown>).payment).toBeUndefined();
    // owner (477) ג: no remarks and no reference of the request, in any field
    expect("remarks" in (post?.body as Record<string, unknown>)).toBe(false);
    expect(JSON.stringify(post?.body)).not.toContain(REQ);
    expect(JSON.stringify(post?.body)).not.toContain("AAAAAAAAAA");
    expect(JSON.stringify(post?.body)).not.toContain("אסמכתא");
  });

  it("answers the earlier document when the lookup finds it, and issues nothing", async () => {
    const s = stub(...auth, on("POST", "/documents/search", 200, { items: [R.receipt, R.taxInvoice], page: 1, pages: 1 }));
    expect(await provider(s.fetch).issueDocument(issue())).toMatchObject({ ok: true, document: { providerDocumentId: "doc-constructed-0001" } });
    expect(s.calls.some((c) => c.method === "POST" && c.url === `${BASE}/documents`)).toBe(false);
  });

  it("a receipt carries one payment line; a line discount is its own negative row", async () => {
    const s = stub(...auth, emptySearch, on("POST", "/documents", 200, R.receipt));
    await provider(s.fetch).issueDocument(
      issue({
        type: "receipt",
        dueDate: null,
        sendEmail: true,
        lines: [{ description: "x", quantity: 1, unitPriceAgorot: 6000, discountAgorot: 1000, vatExempt: true }],
        payments: [{ method: "cash", amountAgorot: 20000, date: "2026-11-19", installments: null, cheque: null }],
      }),
    );
    const body = s.calls.find((c) => c.method === "POST" && c.url === `${BASE}/documents`)?.body as Record<string, unknown>;
    expect(body.type).toBe(400);
    expect(body.dueDate).toBeUndefined();
    // owner (478) ב: from our payment record, up to the document's total
    expect(body.payment).toEqual([{ type: 1, price: 118, currency: "ILS", date: "2026-11-19" }]);
    expect(body.income).toEqual([
      { description: "x", quantity: 1, price: 60, currency: "ILS", vatType: 2 },
      { description: "הנחה", quantity: 1, price: -10, currency: "ILS", vatType: 2 },
    ]);
    expect((body.client as Record<string, unknown>).emails).toEqual(["a@example.com"]);
  });

  it("an answer it cannot read is a retry (the document may exist: the next try's lookup finds it)", async () => {
    const s = stub(...auth, emptySearch, on("POST", "/documents", 200, { id: "x" }));
    expect(await provider(s.fetch).issueDocument(issue())).toEqual({ ok: false, kind: "retry", code: "answer_unreadable" });
  });

  it("maps HTTP failures to short codes without ids or amounts", async () => {
    for (const [status, expected] of [
      [500, { kind: "retry", code: "server_error" }],
      [429, { kind: "retry", code: "throttled" }],
      [400, { kind: "refused", code: "rejected" }],
      [409, { kind: "refused", code: "conflict" }],
      [403, { kind: "auth", code: "forbidden" }],
    ] as const) {
      clearMorningTokens();
      const s = stub(...auth, emptySearch, on("POST", "/documents", status, R.error));
      expect(await provider(s.fetch).issueDocument(issue())).toEqual({ ok: false, ...expected });
    }
  });

  it("credits against the original: reads its client, links it, keeps the reason", async () => {
    const s = stub(...auth, emptySearch, on("GET", "/documents/doc-constructed-0001", 200, R.taxInvoice), on("POST", "/documents", 200, R.credit));
    const answer = await provider(s.fetch).creditDocument({
      idempotencyKey: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      originalProviderDocumentId: "doc-constructed-0001",
      date: "2026-11-22",
      reason: "החזרה",
      lines: [{ description: "שירות", quantity: 1, unitPriceAgorot: 5000, discountAgorot: 0, vatExempt: false }],
      totals: { netAgorot: 5000, vatAgorot: 900, totalAgorot: 5900, rateBp: 1800, pricesIncludeVat: false },
    });
    expect(answer).toMatchObject({ ok: true, document: { type: "credit_invoice", totalAgorot: 5900, vatAgorot: 900, netAgorot: 5000 } });
    const post = s.calls.find((c) => c.method === "POST" && c.url === `${BASE}/documents`);
    expect(post?.body).toMatchObject({ type: 330, linkedDocumentIds: ["doc-constructed-0001"], description: "החזרה", client: { id: R.client.id } });
  });

  it("an original Morning does not hold is refused as original_not_found", async () => {
    const s = stub(...auth, emptySearch);
    const answer = await provider(s.fetch).creditDocument({
      idempotencyKey: REQ, originalProviderDocumentId: "nope", date: "2026-11-22", reason: "x", lines: [],
      totals: { netAgorot: 0, vatAgorot: 0, totalAgorot: 0, rateBp: 0, pricesIncludeVat: false },
    });
    expect(answer).toEqual({ ok: false, kind: "refused", code: "original_not_found" });
  });
});

describe("DOC-06: customers, products, documents, PDFs", () => {
  it("updates a known customer (PUT), and makes one when Morning no longer holds it", async () => {
    const customer = issue().customer;
    let s = stub(...auth, on("PUT", `/clients/${R.client.id}`, 200, R.client));
    expect(await provider(s.fetch).upsertCustomer(customer, R.client.id)).toEqual({ ok: true, providerCustomerId: R.client.id });
    expect(s.calls.find((c) => c.method === "PUT")?.body).toMatchObject({ name: customer.name, accountingKey: customer.externalRef, taxId: "514780123" });
    clearMorningTokens();
    s = stub(...auth, on("PUT", "/clients/gone", 404, R.error), on("POST", "/clients", 200, R.client));
    expect(await provider(s.fetch).upsertCustomer(customer, "gone")).toEqual({ ok: true, providerCustomerId: R.client.id });
  });

  it("makes a product with its price in shekels", async () => {
    const s = stub(...auth, on("POST", "/items", 200, R.item));
    expect(
      await provider(s.fetch).upsertProduct({ externalRef: "product:1", name: "מוצר", sku: "A1", unit: null, priceAgorot: 1990, priceIncludesVat: true, vatExempt: false }),
    ).toEqual({ ok: true, providerProductId: R.item.id });
    expect(s.calls.find((c) => c.url === `${BASE}/items`)?.body).toEqual({ name: "מוצר", description: "מוצר", price: 19.9, currency: "ILS", vatType: 1, catalogNum: "A1" });
  });

  it("lists documents a page at a time, leaving out types we do not keep", async () => {
    const s = stub(...auth, on("POST", "/documents/search", 200, { items: [R.taxInvoice, R.deliveryNote, R.receipt], page: 1, pages: 3 }));
    const page = await provider(s.fetch).listDocuments({ from: "2026-11-01", to: "2026-11-30", cursor: null, pageSize: 100 });
    expect(page).toMatchObject({ ok: true, nextCursor: "2" });
    if (!page.ok) throw new Error("page");
    expect(page.documents.map((d) => d.providerDocumentId)).toEqual(["doc-constructed-0001", "doc-constructed-0002"]);
    expect(page.documents[0]).toMatchObject({
      requestRef: REQ,
      customerRef: "contact:11111111-1111-4111-8111-111111111111",
      dueDate: "2026-12-20",
      rateBp: 1800,
      client: { providerClientId: "cli-constructed-0001", taxId: "514780123", email: "a@example.com", phone: "050-0000000" },
    });
    expect(page.documents[1]).toMatchObject({ allocation: { status: "not_needed" }, netAgorot: null, vatAgorot: null });
  });

  it("reads documents only when every needed field is there", () => {
    expect(parseDocument({ ...R.taxInvoice, number: undefined })).toBeNull();
    expect(parseDocument({ ...R.taxInvoice, amount: "x" })).toBeNull();
    expect(parseDocument(R.deliveryNote)).toBeNull();
    expect(parseDocument({ ...R.taxInvoice, allocationNumber: "12-3" })?.allocation).toEqual({ status: "failed", code: "invalid_number" });
    expect(parseDocument({ ...R.taxInvoice, allocationNumber: undefined })?.allocation).toEqual({ status: "not_needed" });
    expect(requestRefOf("Mexuz: not-a-uuid")).toBeNull();
  });

  it("answers a PDF link, https only", async () => {
    const s = stub(...auth, on("GET", "/documents/doc-constructed-0001/download/links", 200, R.pdfLinks));
    expect(await provider(s.fetch).pdfLink("doc-constructed-0001")).toEqual({ ok: true, url: R.pdfLinks.he });
  });

  it("accepts no webhook", async () => {
    expect(await provider(stub().fetch).verifyWebhook("{}", {})).toBe(false);
  });
});

describe("DOC-06: the worker gets the business's key only from the claim (INT-02)", () => {
  const keyText = randomBytes(32).toString("base64");
  const env = { INVOICE_PROVIDER: "morning", PROVIDER_SECRETS_KEY: keyText, PROVIDER_SECRETS_KEY_VERSION: "3" };
  const key = parseSecretKey(keyText, "3");
  const envelope = encryptSecret(invoiceKeyPlain(CREDS), key, invoiceSecretContext(ORG, "morning", "sandbox", ACCOUNT));
  const job: ClaimedJob = { id: "job-1", lease: "lease-1", kind: "invoice.issue", organization_id: ORG, payload: {}, attempt: 1 };

  it("refuses with an auth code when the key is missing, copied to another business or another account", async () => {
    const source = invoiceProviderSourceFor(env, key ? [key] : []);
    if (!source) throw new Error("source");
    expect(await source.connect(null)).toEqual({ ok: false, kind: "auth", code: "no_key" });
    expect(await source.connect({ organizationId: "22222222-2222-4222-8222-222222222222", envelope, accountRef: ACCOUNT, environment: "sandbox" })).toEqual({ ok: false, kind: "auth", code: "secret_unreadable" });
    expect(await source.connect({ organizationId: ORG, envelope, accountRef: "0".repeat(64), environment: "sandbox" })).toEqual({ ok: false, kind: "auth", code: "secret_unreadable" });
    // review M2: a key kept for another environment never opens here
    expect(await source.connect({ organizationId: ORG, envelope, accountRef: ACCOUNT, environment: "production" })).toEqual({ ok: false, kind: "auth", code: "environment" });
    const productionEnvelope = encryptSecret(invoiceKeyPlain(CREDS), key, invoiceSecretContext(ORG, "morning", "production", ACCOUNT));
    expect(await source.connect({ organizationId: ORG, envelope: productionEnvelope, accountRef: ACCOUNT, environment: "sandbox" })).toEqual({ ok: false, kind: "auth", code: "secret_unreadable" });
    expect(await source.connect({ organizationId: ORG, envelope, accountRef: ACCOUNT, environment: "sandbox" })).toMatchObject({ ok: true, provider: { name: "morning" } });
  });

  it("the issue handler ends a request without a key as auth:no_key, final, asking Morning nothing", async () => {
    const source = invoiceProviderSourceFor(env, key ? [key] : []);
    if (!source) throw new Error("source");
    const recorded: Record<string, unknown>[] = [];
    const handler = createInvoiceIssueHandler({
      provider: source,
      calls: {
        claim: async () => ({ request_id: REQ, provider: "morning", request: { doc_type: "tax_invoice", doc_date: "2026-11-20", due_date: null, locale: "he", send_email: false, customer: { external_ref: "c", name: "n", tax_id: null, address: null, email: null, is_business: false }, lines: [], totals: { net_agorot: 0, vat_agorot: 0, total_agorot: 0, rate_bp: 0, prices_include_vat: false } }, credentials: null }),
        record: async (_job, result) => (recorded.push(result), { status: "failed" }),
      },
    });
    expect(await handler(job)).toEqual({ status: "done" });
    expect(recorded).toEqual([{ ok: false, code: "auth:no_key", final: true }]);
  });

  it("the pull handler hands the claim's credentials to the source", async () => {
    const seen: unknown[] = [];
    const handler = createInvoiceDocumentsHandler({
      provider: { name: "morning", connect: async (credentials) => (seen.push(credentials), { ok: false, kind: "auth", code: "no_key" }) },
      calls: {
        claim: async () => ({ pull_id: "p", kind: "pull", provider: "morning", from: "2026-11-01", to: "2026-11-30", cursor: null, page_size: 100, credentials: { organization_id: ORG, envelope, account_ref: ACCOUNT, environment: "sandbox" } }),
        record: async () => ({ status: "failed" }),
      },
    });
    await handler({ ...job, kind: "documents.pull" });
    expect(seen).toEqual([{ organizationId: ORG, envelope, accountRef: ACCOUNT, environment: "sandbox" }]);
  });
});

describe("DOC-06 review fixes", () => {
  it("H1: a lookup that did not reach the last page never answers not_found, and issues nothing", async () => {
    const s = stub(...auth, on("POST", "/documents/search", 200, { items: [R.receipt], page: 1, pages: 12 }), (call) => {
      if (call.method === "POST" && call.url === `${BASE}/documents/search`) {
        const page = (call.body as { page: number }).page;
        return { status: 200, json: { items: [R.receipt], page, pages: 12 } };
      }
    });
    const p = provider(s.fetch);
    expect(await p.findDocument(REQ)).toEqual({ ok: false, kind: "retry", code: "lookup_incomplete" });
    expect(s.calls.filter((c) => c.url.endsWith("/documents/search"))).toHaveLength(10);
    // only the spec's search fields: sort by documentDate (no creationDate sort, no `order` field)
    const searched = s.calls.find((c) => c.url.endsWith("/documents/search"))?.body as Record<string, unknown>;
    expect(Object.keys(searched).sort()).toEqual(["fromDate", "page", "pageSize", "sort", "toDate", "type"]);
    expect(searched.sort).toBe("documentDate");
    expect(await p.issueDocument(issue())).toEqual({ ok: false, kind: "retry", code: "lookup_incomplete" });
    expect(s.calls.some((c) => c.method === "POST" && c.url === `${BASE}/documents`)).toBe(false);
  });

  it("review M1: every lookup searches the day ± 1 (a match is judged on its own day); none: ~14 months", async () => {
    const s = stub(...auth, emptySearch, on("POST", "/documents", 200, R.taxInvoice));
    await provider(s.fetch).findDocument(REQ, { date: "2026-11-20" });
    expect(s.calls.find((c) => c.url.endsWith("/documents/search"))?.body).toMatchObject({ fromDate: "2026-11-19", toDate: "2026-11-21" });
    const t = stub(...auth, emptySearch, on("POST", "/documents", 200, R.taxInvoice));
    await provider(t.fetch, { cacheKey: "other" }).issueDocument(issue({ date: "2026-12-31" }));
    expect(t.calls.find((c) => c.url.endsWith("/documents/search"))?.body).toMatchObject({ fromDate: "2026-12-30", toDate: "2027-01-01" });
    const u = stub(...auth, emptySearch);
    await provider(u.fetch, { cacheKey: "third", now: () => Date.parse("2026-11-20T12:00:00Z") }).findDocument(REQ);
    expect(u.calls.find((c) => c.url.endsWith("/documents/search"))?.body).toMatchObject({ fromDate: "2025-10-16", toDate: "2026-12-21" });
    const v = stub(...auth, emptySearch);
    await provider(v.fetch, { cacheKey: "fourth" }).findDocument(REQ, { date: "2026-11-01", match: MATCH });
    expect(v.calls.find((c) => c.url.endsWith("/documents/search"))?.body).toMatchObject({ fromDate: "2026-11-19", toDate: "2026-11-21" });
  });

  it("review H2: the search is never narrowed by client (kept id, this try's id, or none)", async () => {
    const searchBodyOf = (s: ReturnType<typeof stub>) => s.calls.find((c) => c.url.endsWith("/documents/search"))?.body as Record<string, unknown>;
    const a = stub(...auth, emptySearch);
    await provider(a.fetch).findDocument(REQ, { match: { ...MATCH, keptClientId: "cli-1" } });
    expect("clientId" in searchBodyOf(a)).toBe(false);
    const b = stub(...auth, emptySearch, on("POST", "/documents", 200, R.taxInvoice));
    await provider(b.fetch, { cacheKey: "b" }).issueDocument(issue(), { keptClientId: "cli-2" });
    expect("clientId" in searchBodyOf(b)).toBe(false);
  });

  it("M2: up to 10 pages; not_found only after the last page was read", async () => {
    const pages = (last: number) =>
      stub(...auth, (call) => {
        if (call.method === "POST" && call.url === `${BASE}/documents/search`) {
          const page = (call.body as { page: number }).page;
          return { status: 200, json: { items: [R.receipt], page, pages: last } };
        }
      });
    const ten = pages(10);
    expect(await provider(ten.fetch).findDocument(REQ, { match: MATCH })).toEqual({ ok: false, kind: "refused", code: "not_found" });
    expect(ten.calls.filter((c) => c.url.endsWith("/documents/search"))).toHaveLength(10);
    const eleven = pages(11);
    expect(await provider(eleven.fetch, { cacheKey: "e" }).findDocument(REQ, { match: MATCH })).toEqual({ ok: false, kind: "retry", code: "lookup_incomplete" });
  });

  it("M-a: a 404 anywhere on the way (the search, /businesses/me) is never 'not found': the lookup is incomplete", async () => {
    const searchGone = stub(...auth, on("POST", "/documents/search", 404, R.error));
    expect(await provider(searchGone.fetch).findDocument(REQ)).toEqual({ ok: false, kind: "retry", code: "lookup_incomplete" });
    clearMorningTokens();
    const meGone = stub(on("POST", TOKEN_URL, 200, R.token), on("GET", "/businesses/me", 404, R.error));
    expect(await provider(meGone.fetch).findDocument(REQ)).toEqual({ ok: false, kind: "retry", code: "lookup_incomplete" });
    // the issue path issues nothing on either
    clearMorningTokens();
    const issuing = stub(...auth, on("POST", "/documents/search", 404, R.error), on("POST", "/documents", 200, R.taxInvoice));
    expect(await provider(issuing.fetch).issueDocument(issue())).toEqual({ ok: false, kind: "retry", code: "lookup_incomplete" });
    expect(issuing.calls.some((c) => c.method === "POST" && c.url === `${BASE}/documents`)).toBe(false);
    // the late path: the handler records a retry, never not_at_provider
    clearMorningTokens();
    const recorded: Record<string, unknown>[] = [];
    const handler = createInvoiceIssueHandler({
      provider: { name: "morning", connect: async () => ({ ok: true, provider: provider(searchGone.fetch) }) },
      calls: { claim: async () => ({ request_id: REQ, provider: "morning", late: true, doc_date: "2026-11-20" }), record: async (_j, r) => (recorded.push(r), { status: "pending" }) },
    });
    await handler({ id: "j", lease: "l", kind: "invoice.issue", organization_id: ORG, payload: {}, attempt: 2 });
    expect(recorded).toEqual([{ ok: false, code: "lookup_incomplete", final: false }]);
  });

  it("M-b: a matching item that cannot be read is a retry, never skipped (no issue follows)", async () => {
    const broken = { ...R.taxInvoice, number: undefined };
    const s = stub(...auth, on("POST", "/documents/search", 200, { items: [broken], page: 1, pages: 1 }), on("POST", "/documents", 200, R.taxInvoice));
    expect(await provider(s.fetch).issueDocument(issue())).toEqual({ ok: false, kind: "retry", code: "answer_unreadable" });
    expect(s.calls.some((c) => c.method === "POST" && c.url === `${BASE}/documents`)).toBe(false);
  });

  it("M-b: a full page without a page count is not the last page", async () => {
    const full = Array.from({ length: 100 }, (_, i) => ({ ...R.receipt, id: `r${i}` }));
    const s = stub(...auth, (call) => (call.url.endsWith("/documents/search") ? { status: 200, json: { items: full, page: (call.body as { page: number }).page } } : undefined));
    expect(await provider(s.fetch).findDocument(REQ)).toEqual({ ok: false, kind: "retry", code: "lookup_incomplete" });
    // a short page without a count is the last
    clearMorningTokens();
    const t = stub(...auth, on("POST", "/documents/search", 200, { items: [R.receipt], page: 1 }));
    expect(await provider(t.fetch).findDocument(REQ, { match: MATCH })).toEqual({ ok: false, kind: "refused", code: "not_found" });
    // the pull pages on past a full page without a count
    clearMorningTokens();
    const u = stub(...auth, on("POST", "/documents/search", 200, { items: full, page: 1 }));
    expect(await provider(u.fetch).listDocuments({ from: "2026-11-01", to: "2026-11-30", cursor: null, pageSize: 100 })).toMatchObject({ ok: true, nextCursor: "2" });
  });

  it("delta review: no time left before the claim hands the job back uncounted, never claimed (both handlers)", async () => {
    let claimed = 0;
    const issueHandler = createInvoiceIssueHandler({
      provider: { name: "morning", connect: async () => ({ ok: false, kind: "auth", code: "no_key" }) },
      timeLeftMs: () => 15_000,
      calls: { claim: async () => ((claimed += 1), { refused: "stale" }), record: async () => ({ status: "failed" }) },
    });
    expect(await issueHandler({ id: "j", lease: "l", kind: "invoice.issue", organization_id: ORG, payload: {}, attempt: 1 })).toEqual({ status: "yield" });
    const pullHandler = createInvoiceDocumentsHandler({
      provider: { name: "morning", connect: async () => ({ ok: false, kind: "auth", code: "no_key" }) },
      timeLeftMs: () => 1_000,
      calls: { claim: async () => ((claimed += 1), { refused: "stale" }), record: async () => ({ status: "failed" }) },
    });
    expect(await pullHandler({ id: "j", lease: "l", kind: "documents.pull", organization_id: ORG, payload: {}, attempt: 1 })).toEqual({ status: "yield" });
    expect(claimed).toBe(0);
  });

  it("the handler's overall deadline: nothing is posted after it fired", async () => {
    let searched = 0;
    const s = stub(...auth, (call) => {
      if (call.url.endsWith("/documents/search")) {
        searched += 1;
        return { status: 200, json: { items: [], page: 1, pages: 1 } };
      }
    });
    const slowFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      // each call takes 30 ms
      await new Promise((resolve) => setTimeout(resolve, 30));
      return s.fetch(input, init);
    }) as typeof fetch;
    const recorded: Record<string, unknown>[] = [];
    const handler = createInvoiceIssueHandler({
      provider: { name: "morning", connect: async () => ({ ok: true, provider: provider(slowFetch, { cacheKey: "slow" }) }) },
      timeoutMs: 10_000,
      // 15 s margin: a lease with 15.05 s left gives the run 50 ms
      timeLeftMs: () => 15_050,
      calls: {
        claim: async () => ({ request_id: REQ, provider: "morning", request: { doc_type: "proforma", doc_date: "2026-11-20", due_date: null, locale: "he", send_email: false, customer: { external_ref: "c", name: "n", tax_id: null, address: null, email: null, is_business: false }, lines: [], totals: { net_agorot: 0, vat_agorot: 0, total_agorot: 0, rate_bp: 0, prices_include_vat: false } }, provider_customer: { id: "cli", current: true } }),
        record: async (_job, result) => (recorded.push(result), { status: "pending" }),
      },
    });
    await handler({ id: "j", lease: "l", kind: "invoice.issue", organization_id: ORG, payload: {}, attempt: 1 });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(recorded).toEqual([{ ok: false, code: "timeout", final: false }]);
    expect(s.calls.some((c) => c.method === "POST" && c.url === `${BASE}/documents`)).toBe(false);
    void searched;
  });

  it("M1: once the signal fired nothing more is sent: never POST /documents after the handler gave up", async () => {
    const controller = new AbortController();
    const s = stub(...auth, (call) => {
      if (call.url.endsWith("/documents/search")) {
        controller.abort();
        return { status: 200, json: { items: [], page: 1, pages: 1 } };
      }
    });
    expect(await provider(s.fetch).issueDocument(issue(), { signal: controller.signal })).toEqual({ ok: false, kind: "retry", code: "aborted" });
    expect(s.calls.some((c) => c.method === "POST" && c.url === `${BASE}/documents`)).toBe(false);
  });

  it("M1: the issue handler's timeout fires the adapter's signal", async () => {
    let seenSignal: AbortSignal | undefined;
    const recorded: Record<string, unknown>[] = [];
    const slow = {
      name: "morning",
      connect: async () => ({
        ok: true as const,
        provider: {
          ...provider(stub().fetch),
          issueDocument: (_request: IssueRequest, options?: { signal?: AbortSignal }) => {
            seenSignal = options?.signal;
            return new Promise<never>(() => {});
          },
        },
      }),
    };
    const handler = createInvoiceIssueHandler({
      provider: slow,
      timeoutMs: 20,
      calls: {
        claim: async () => ({ request_id: REQ, provider: "morning", request: { doc_type: "proforma", doc_date: "2026-11-20", due_date: null, locale: "he", send_email: false, customer: { external_ref: "c", name: "n", tax_id: null, address: null, email: null, is_business: false }, lines: [], totals: { net_agorot: 0, vat_agorot: 0, total_agorot: 0, rate_bp: 0, prices_include_vat: false } }, provider_customer: { id: "cli", current: true } }),
        record: async (_job, result) => (recorded.push(result), { status: "pending" }),
      },
    });
    await handler({ id: "j", lease: "l", kind: "invoice.issue", organization_id: ORG, payload: {}, attempt: 1 });
    expect(seenSignal?.aborted).toBe(true);
    expect(recorded).toEqual([{ ok: false, code: "timeout", final: false }]);
  });

  it("owner (480) ג: the handler sends the provider's own totals with the answer", async () => {
    const s = stub(...auth, emptySearch, on("POST", "/documents", 200, { ...R.taxInvoice, amount: 118.01, vat: 18.01 }));
    const recorded: Record<string, unknown>[] = [];
    const handler = createInvoiceIssueHandler({
      provider: { name: "morning", connect: async () => ({ ok: true, provider: provider(s.fetch) }) },
      calls: {
        claim: async () => ({ request_id: REQ, provider: "morning", request: { doc_type: "tax_invoice", doc_date: "2026-11-20", due_date: null, locale: "he", send_email: false, customer: { external_ref: "c", name: "n", tax_id: null, address: null, email: null, is_business: false }, lines: [{ description: "x", quantity: 1, unit_price_agorot: 10000, discount_agorot: 0, vat_exempt: false }], totals: { net_agorot: 10000, vat_agorot: 1800, total_agorot: 11800, rate_bp: 1800, prices_include_vat: false } }, provider_customer: { id: "cli", current: true } }),
        record: async (_job, result) => (recorded.push(result), { status: "issued" }),
      },
    });
    await handler({ id: "j", lease: "l", kind: "invoice.issue", organization_id: ORG, payload: {}, attempt: 2 });
    expect(recorded[0]).toMatchObject({ ok: true, provider_totals: { total_agorot: 11801, net_agorot: 10000, vat_agorot: 1801 } });
    // owner (477) ג: the pre-check searches that day only, narrowed to the kept client
    const body = s.calls.find((c) => c.url.endsWith("/documents/search"))?.body as Record<string, unknown>;
    expect(body).toMatchObject({ fromDate: "2026-11-19", toDate: "2026-11-21" });
    expect("clientId" in body).toBe(false);
  });

  it("review H2: a kept client id does not narrow the pre-check, also when its details are updated in this try", async () => {
    const s = stub(...auth, emptySearch, on("PUT", "/clients/cli-old", 200, { id: "cli-old" }), on("POST", "/documents", 200, R.taxInvoice));
    const handler = createInvoiceIssueHandler({
      provider: { name: "morning", connect: async () => ({ ok: true, provider: provider(s.fetch) }) },
      calls: {
        claim: async () => ({ request_id: REQ, provider: "morning", request: { doc_type: "tax_invoice", doc_date: "2026-11-20", due_date: null, locale: "he", send_email: false, customer: { external_ref: "c", name: "n", tax_id: null, address: null, email: null, is_business: false }, lines: [{ description: "x", quantity: 1, unit_price_agorot: 10000, discount_agorot: 0, vat_exempt: false }], totals: { net_agorot: 10000, vat_agorot: 1800, total_agorot: 11800, rate_bp: 1800, prices_include_vat: false } }, provider_customer: { id: "cli-old", current: false } }),
        record: async () => ({ status: "issued" }),
      },
    });
    await handler({ id: "j", lease: "l", kind: "invoice.issue", organization_id: ORG, payload: {}, attempt: 2 });
    const search = s.calls.find((c) => c.url.endsWith("/documents/search"))?.body as Record<string, unknown>;
    expect(search).toBeDefined();
    expect("clientId" in search).toBe(false);
  });

  it("owner (478) ב: a receipt is never sent without payments that cover it; a cheque carries its details", async () => {
    const s = stub(...auth, emptySearch, on("POST", "/documents", 200, R.receipt));
    expect(await provider(s.fetch).issueDocument(issue({ type: "receipt", payments: [] }))).toEqual({ ok: false, kind: "refused", code: "payment_missing" });
    expect(s.calls).toHaveLength(0);
    expect(
      paymentRows(
        [
          { method: "cheque", amountAgorot: 5000, date: "2026-11-01", installments: null, cheque: { number: "123", bank: "12", bankName: null, branch: "600", account: "123456", dueDate: "2026-12-01" } },
          { method: "credit", amountAgorot: 9000, date: "2026-11-02", installments: 3, cheque: null },
        ],
        11800,
      ),
    ).toEqual([
      { type: 2, price: 50, currency: "ILS", date: "2026-12-01", chequeNum: "123", bankName: "הפועלים", bankBranch: "600", bankAccount: "123456" },
      { type: 3, price: 68, currency: "ILS", date: "2026-11-02", numPayments: 3 },
    ]);
  });

  it("owner (482), 24 November 2026: a cheque sends the bank's name without the word 'בנק'; an 'other' bank its typed name", () => {
    expect(CHEQUE_BANK_VALUE).toBe("name");
    expect(chequeBankValue({ bank: "12", bankName: null })).toBe("הפועלים");
    expect(chequeBankValue({ bank: "10", bankName: null })).toBe("לאומי");
    expect(chequeBankValue({ bank: "20", bankName: null })).toBe("מזרחי טפחות");
    // a name that does not start with the word is sent whole
    // review L4: a leading "הבנק " is the same word
    expect(chequeBankValue({ bank: "31", bankName: null })).toBe("הבינלאומי");
    expect(chequeBankValue({ bank: "other", bankName: "הבנק הזר" })).toBe("הזר");
    expect(chequeBankValue({ bank: "other", bankName: "הבנק" })).toBeNull();
    expect(chequeBankValue({ bank: "18", bankName: null })).toBe("One Zero");
    expect(chequeBankValue({ bank: "12", bankName: null }, "code")).toBe("12");
    expect(chequeBankValue({ bank: "other", bankName: " בנק בחו\"ל " })).toBe('בחו"ל');
    expect(chequeBankValue({ bank: "other", bankName: "Bank X" })).toBe("Bank X");
    expect(chequeBankValue({ bank: "other", bankName: "  בנק  " })).toBeNull();
    expect(chequeBankValue({ bank: "other", bankName: "בנקאות" })).toBe("בנקאות");
    expect(chequeBankValue({ bank: "other", bankName: null })).toBeNull();
    expect(chequeBankValue({ bank: null, bankName: null })).toBeNull();
    for (const bank of ISRAELI_BANKS) {
      const value = chequeBankValue({ bank: bank.code, bankName: null });
      expect(value, bank.code).toBeTruthy();
      expect(value!.startsWith("בנק"), bank.code).toBe(false);
      expect(value, bank.code).toBe(value!.trim());
      expect(morningBankName(bank.name), bank.code).toBe(value);
    }
    expect(
      paymentRows([{ method: "cheque", amountAgorot: 100, date: "2026-11-01", installments: null, cheque: { number: "9", bank: "other", bankName: "Bank X", branch: null, account: "77", dueDate: null } }], 100),
    ).toEqual([{ type: 2, price: 1, currency: "ILS", date: "2026-11-01", chequeNum: "9", bankName: "Bank X", bankAccount: "77" }]);
    // owner (483) א: a standing order goes as a bank transfer
    expect(paymentRows([{ method: "standing_order", amountAgorot: 100, date: "2026-11-01", installments: null, cheque: null }], 100)[0]).toMatchObject({ type: 4 });
  });

  it("L3: the connect check's token is forgotten; L4: ids that could change a path are refused before any call", async () => {
    const s = stub(...auth, emptySearch);
    const p = provider(s.fetch, { cacheKey: "forget-me" });
    await p.findDocument(REQ);
    expect(morningTokenCount()).toBe(1);
    forgetMorningToken("forget-me");
    expect(morningTokenCount()).toBe(0);
    for (const id of ["..", ".", "a/b", "", "x\u0001"]) expect(safePathId(id)).toBeNull();
    expect(safePathId("doc-1")).toBe("doc-1");
    const before = s.calls.length;
    expect(await p.getDocument("..")).toEqual({ ok: false, kind: "refused", code: "bad_id" });
    expect(await p.pdfLink("a/b")).toEqual({ ok: false, kind: "refused", code: "bad_id" });
    expect(s.calls.length).toBe(before);
  });
});

describe("DOC-06, owner (501): a payment of method 'other' is never sent to Morning", () => {
  it("only our six other methods are sent; Bit / PayBox as a payment app (10) with no appType", () => {
    for (const method of ["cash", "cheque", "credit", "transfer", "standing_order", "bit_paybox"]) expect(morningSendsPaymentMethod(method)).toBe(true);
    expect(morningSendsPaymentMethod("other")).toBe(false);
    expect(morningSendsPaymentMethod("toString")).toBe(false);
    const row = paymentRows([{ method: "bit_paybox", amountAgorot: 500, date: "2026-11-01", installments: null, cheque: null }], 500)[0];
    expect(row).toEqual({ type: 10, price: 5, currency: "ILS", date: "2026-11-01" });
    expect(() => paymentRows([{ method: "other", amountAgorot: 500, date: "2026-11-01", installments: null, cheque: null }], 500)).toThrow();
  });

  it("the adapter refuses before any call to Morning", async () => {
    const s = stub(...auth, emptySearch, on("POST", "/documents", 200, R.receipt));
    const answer = await provider(s.fetch).issueDocument(
      issue({
        type: "receipt",
        dueDate: null,
        payments: [
          { method: "cash", amountAgorot: 5000, date: "2026-11-19", installments: null, cheque: null },
          { method: "other", amountAgorot: 6800, date: "2026-11-19", installments: null, cheque: null },
        ],
      }),
    );
    expect(answer).toEqual({ ok: false, kind: "refused", code: "payment_method_other" });
    expect(s.calls).toHaveLength(0);
  });

  it("the person is told to change the payment's method: before queueing, and on a request that ended for it", () => {
    expect(MORNING_PAYMENT_OTHER).toContain('"אחר"');
    expect(MORNING_PAYMENT_OTHER).toContain("שנו את אמצעי התשלום");
    expect(issueEndedText("failed", "payment_method_other", null)).toContain("שנו את אמצעי התשלום");
    const action = readFileSync(join(process.cwd(), "src/features/invoicing/issue-actions.ts"), "utf8");
    const check = action.indexOf("fail(MORNING_PAYMENT_OTHER");
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(action.indexOf("await beginIssue("));
  });
});

describe("DOC-06, owner (502): a cheque is never sent to Morning without its account number", () => {
  const cheque = (account: string | null | undefined) => ({
    method: "cheque" as const,
    amountAgorot: 5000,
    date: "2026-11-19",
    installments: null,
    cheque: { number: "1001", bank: "12", bankName: null, branch: "001", ...(account === undefined ? {} : { account }), dueDate: "2026-11-30" },
  });

  it("the rule: a cheque needs 1..20 digits; other methods never", () => {
    expect(morningChequeAccountMissing(cheque("123456"))).toBe(false);
    expect(morningChequeAccountMissing(cheque(null))).toBe(true);
    expect(morningChequeAccountMissing(cheque(undefined))).toBe(true);
    expect(morningChequeAccountMissing(cheque(""))).toBe(true);
    expect(morningChequeAccountMissing(cheque("12-34"))).toBe(true);
    expect(morningChequeAccountMissing({ method: "cash", cheque: null })).toBe(false);
    expect(morningChequeAccountMissing({ method: "cheque", cheque: null })).toBe(true);
    expect(() => paymentRows([cheque(null)], 5000)).toThrow();
    expect(paymentRows([cheque("123456")], 5000)[0]).toEqual({
      type: 2, price: 50, currency: "ILS", date: "2026-11-30", chequeNum: "1001", bankName: "הפועלים", bankBranch: "001", bankAccount: "123456",
    });
  });

  it("the adapter refuses before any call to Morning", async () => {
    const s = stub(...auth, emptySearch, on("POST", "/documents", 200, R.receipt));
    const answer = await provider(s.fetch).issueDocument(issue({ type: "receipt", dueDate: null, payments: [cheque(null), { ...cheque("1"), amountAgorot: 6800 }] }));
    expect(answer).toEqual({ ok: false, kind: "refused", code: "cheque_account_missing" });
    expect(s.calls).toHaveLength(0);
  });

  it("the person is told before queueing, and on a request that ended for it", () => {
    expect(MORNING_CHEQUE_ACCOUNT).toContain("כדי להפיק קבלה ב-Morning צריך למלא מספר חשבון בצ'ק");
    expect(issueEndedText("failed", "cheque_account_missing", null)).toContain("מספר חשבון בצ'ק");
    const action = readFileSync(join(process.cwd(), "src/features/invoicing/issue-actions.ts"), "utf8");
    const check = action.indexOf("fail(MORNING_CHEQUE_ACCOUNT");
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(action.indexOf("await beginIssue("));
  });
});

describe("DOC-06 (sandbox, 24 November 2026): a client Morning already has (400 errorCode 1010)", () => {
  const EXISTING = "0f1e2d3c-4b5a-4968-8776-655443322110";
  const dup = (message: string, errorCode: unknown = 1010) => ({ errorCode, errorMessage: message });

  it("the existing id is read only from exactly that answer, with exactly one id in the message", () => {
    expect(existingClientId(400, dup(`הלקוח כבר קיים (${EXISTING})`))).toBe(EXISTING);
    expect(existingClientId(400, dup(`exists: ${EXISTING.toUpperCase()} / ${EXISTING}`))).toBe(EXISTING);
    expect(existingClientId(400, dup(`הלקוח כבר קיים (${EXISTING})`, "1010"))).toBe(EXISTING);
    expect(existingClientId(400, dup("הלקוח כבר קיים"))).toBeNull();
    expect(existingClientId(400, dup(`${EXISTING} or 11111111-2222-4333-8444-555555555555`))).toBeNull();
    expect(existingClientId(400, dup(`הלקוח כבר קיים (${EXISTING})`, 1011))).toBeNull();
    expect(existingClientId(409, dup(`הלקוח כבר קיים (${EXISTING})`))).toBeNull();
    expect(existingClientId(400, null)).toBeNull();
    expect(existingClientId(400, [dup(EXISTING)])).toBeNull();
    expect(existingClientId(400, { errorCode: 1010, errorMessage: 42 })).toBeNull();
  });

  it("upsertCustomer reads that client and takes it when its accountingKey is empty or ours, then updates it", async () => {
    const customer = issue().customer;
    for (const accountingKey of [undefined, null, "", customer.externalRef]) {
      clearMorningTokens();
      const s = stub(
        ...auth,
        on("POST", "/clients", 400, dup(`לקוח בשם זה כבר קיים: ${EXISTING}`)),
        on("GET", `/clients/${EXISTING}`, 200, { id: EXISTING, name: "x", ...(accountingKey === undefined ? {} : { accountingKey }) }),
        on("PUT", `/clients/${EXISTING}`, 200, { ...R.client, id: EXISTING }),
      );
      expect(await provider(s.fetch).upsertCustomer(customer, null)).toEqual({ ok: true, providerCustomerId: EXISTING });
      const put = s.calls.find((c) => c.method === "PUT");
      expect(put?.url).toBe(`${BASE}/clients/${EXISTING}`);
      expect(put?.body).toEqual(s.calls.find((c) => c.method === "POST" && c.url === `${BASE}/clients`)?.body);
      expect(s.calls.filter((c) => c.method === "POST" && c.url === `${BASE}/clients`)).toHaveLength(1);
    }
  });

  it("review M2: a client keyed to another record, or one that cannot be read, is not taken (no update)", async () => {
    const customer = issue().customer;
    let s = stub(
      ...auth,
      on("POST", "/clients", 400, dup(EXISTING)),
      on("GET", `/clients/${EXISTING}`, 200, { id: EXISTING, accountingKey: "contact:someone-else" }),
      on("PUT", `/clients/${EXISTING}`, 200, { ...R.client, id: EXISTING }),
    );
    expect(await provider(s.fetch).upsertCustomer(customer, null)).toEqual({ ok: false, kind: "refused", code: "rejected" });
    expect(s.calls.some((c) => c.method === "PUT")).toBe(false);
    s = stub(...auth, on("POST", "/clients", 400, dup(EXISTING)), on("GET", `/clients/${EXISTING}`, 500, R.error), on("PUT", `/clients/${EXISTING}`, 200, R.client));
    expect(await provider(s.fetch).upsertCustomer(customer, null)).toEqual({ ok: false, kind: "refused", code: "rejected" });
    expect(s.calls.some((c) => c.method === "PUT")).toBe(false);
    expect(clientAdoptable({ accountingKey: "  " }, "contact:1")).toBe(true);
    expect(clientAdoptable({ accountingKey: "contact:1" }, "contact:1")).toBe(true);
    expect(clientAdoptable({ accountingKey: "contact:2" }, "contact:1")).toBe(false);
    expect(clientAdoptable({ accountingKey: "contact:2" }, null)).toBe(false);
    expect(clientAdoptable({ accountingKey: 5 }, "5")).toBe(false);
    expect(clientAdoptable(null, "contact:1")).toBe(false);
  });

  it("review M1: an id-like token we sent ourselves (echoed into the message) is never taken", async () => {
    const echoed = "11111111-1111-4111-8111-111111111111";
    expect(existingClientId(400, dup(`הלקוח ${echoed} כבר קיים`), { name: "x", accountingKey: `contact:${echoed}` })).toBeNull();
    expect(existingClientId(400, dup(`הלקוח ${echoed.toUpperCase()} כבר קיים`), { emails: [`${echoed}@example.com`] })).toBeNull();
    expect(existingClientId(400, dup(`הלקוח ${EXISTING} כבר קיים`), { name: "x", accountingKey: `contact:${echoed}` })).toBe(EXISTING);
    const customer = { ...issue().customer, externalRef: `contact:${echoed}` };
    const s = stub(...auth, on("POST", "/clients", 400, dup(`exists: contact:${echoed}`)), on("GET", `/clients/${echoed}`, 200, { id: echoed }), on("PUT", `/clients/${echoed}`, 200, R.client));
    expect(await provider(s.fetch).upsertCustomer(customer, null)).toEqual({ ok: false, kind: "refused", code: "rejected" });
    expect(s.calls.some((c) => (c.method === "GET" && c.url.includes("/clients/")) || c.method === "PUT")).toBe(false);
  });

  it("no id in the answer, another error, or a failed update: the failure stands", async () => {
    const customer = issue().customer;
    let s = stub(...auth, on("POST", "/clients", 400, dup("הלקוח כבר קיים")));
    expect(await provider(s.fetch).upsertCustomer(customer, null)).toEqual({ ok: false, kind: "refused", code: "rejected" });
    expect(s.calls.some((c) => c.method === "PUT")).toBe(false);
    s = stub(...auth, on("POST", "/clients", 400, dup(`${EXISTING}`, 2000)));
    expect(await provider(s.fetch).upsertCustomer(customer, null)).toEqual({ ok: false, kind: "refused", code: "rejected" });
    s = stub(...auth, on("POST", "/clients", 400, dup(EXISTING)), on("GET", `/clients/${EXISTING}`, 200, { id: EXISTING }), on("PUT", `/clients/${EXISTING}`, 500, R.error));
    expect(await provider(s.fetch).upsertCustomer(customer, null)).toEqual({ ok: false, kind: "retry", code: "server_error" });
    // a product is never taken this way
    s = stub(...auth, on("POST", "/items", 400, dup(EXISTING)));
    const product = await provider(s.fetch).upsertProduct({ name: "x", description: null, priceAgorot: 100, vatExempt: false, sku: null } as never, null);
    expect(product.ok).toBe(false);
    expect(s.calls.some((c) => c.method === "PUT")).toBe(false);
  });
});

describe("DOC-06, owner (477): references written before 021377 are still read", () => {
  const SHORT = "AAAAAAAAAA";
  const at = (id: string, remarks: string) => ({ ...R.taxInvoice, id, remarks });

  it("the short form was 'אסמכתא: <first 10 hex, upper case, no dashes>'", () => {
    expect(shortRequestRef("0f1e2d3c-4b5a-4968-8776-655443322110")).toBe("0F1E2D3C4B");
    expect(shortRequestRef("not-a-uuid")).toBeNull();
    expect(shortRequestRef(REQ)).toBe(SHORT);
  });

  it("the shared fixture: requestRefOf's refs and their kind (app.invoice_request_ref_kind reads the same file)", () => {
    for (const c of REF_KINDS.texts) expect(requestRefOf(c.text), c.text).toBe(c.ref);
    for (const c of REF_KINDS.kinds) expect(requestRefKind(c.ref), String(c.ref)).toBe(c.kind);
    // every ref requestRefOf answers has a kind
    for (const c of REF_KINDS.texts) if (c.ref !== null) expect(requestRefKind(c.ref)).not.toBeNull();
  });

  it("requestRefOf reads both forms; the short one only as exactly 10 hex characters", () => {
    expect(requestRefOf(`Mexuz: ${REQ}`)).toBe(REQ);
    expect(requestRefOf(`הערה כלשהי · אסמכתא: ${SHORT}`)).toBe(SHORT);
    expect(requestRefOf(`אסמכתא: ${SHORT}1`)).toBeNull();
    expect(requestRefOf("אסמכתא: AAAAAAAAA")).toBeNull();
    expect(requestRefOf("אסמכתא: aaaaaaaaaa")).toBeNull();
    expect(requestRefOf(`אסמכתא: ${SHORT}X`)).toBeNull();
    expect(requestRefOf(`אסמכתא: ${SHORT} `)).toBe(SHORT);
    expect(requestRefMatch(REQ, REQ)).toBe("exact");
    expect(requestRefMatch(SHORT, REQ)).toBe("short");
    expect(requestRefMatch("BBBBBBBBBB", REQ)).toBeNull();
    expect(requestRefMatch(null, REQ)).toBeNull();
    expect(parseDocument(at("doc-short", `אסמכתא: ${SHORT}`))?.requestRef).toBe(SHORT);
  });

  it("the issue sends no reference, and still finds a document of either old form", async () => {
    let s = stub(...auth, emptySearch, on("POST", "/documents", 200, R.taxInvoice));
    await provider(s.fetch).issueDocument(issue());
    expect("remarks" in (s.calls.find((c) => c.method === "POST" && c.url === `${BASE}/documents`)?.body as Record<string, unknown>)).toBe(false);
    for (const remarks of [`Mexuz: ${REQ}`, `אסמכתא: ${SHORT}`]) {
      s = stub(...auth, on("POST", "/documents/search", 200, { items: [R.receipt, at("doc-found", remarks)], page: 1, pages: 1 }));
      expect(await provider(s.fetch).issueDocument(issue())).toMatchObject({ ok: true, document: { providerDocumentId: "doc-found" } });
      expect(s.calls.some((c) => c.method === "POST" && c.url === `${BASE}/documents`)).toBe(false);
    }
  });

  it("two documents with the same short ref: lookup_incomplete, never a wrong document and never a second issue", async () => {
    const s = stub(
      ...auth,
      on("POST", "/documents/search", 200, { items: [at("doc-a", `אסמכתא: ${SHORT}`), at("doc-b", `אסמכתא: ${SHORT}`)], page: 1, pages: 1 }),
      on("POST", "/documents", 200, R.taxInvoice),
    );
    const answer = await provider(s.fetch).issueDocument(issue());
    expect(answer).toMatchObject({ ok: false, code: "lookup_incomplete" });
    expect(s.calls.some((c) => c.method === "POST" && c.url === `${BASE}/documents`)).toBe(false);
  });

  it("a short match on one page and another on a later page: lookup_incomplete; the full old id wins over a short match", async () => {
    let s = stub(...auth, (call) =>
      call.url.endsWith("/documents/search")
        ? { status: 200, json: { items: [at(`doc-p${(call.body as { page: number }).page}`, `אסמכתא: ${SHORT}`)], page: (call.body as { page: number }).page, pages: 2 } }
        : undefined,
    );
    expect(await provider(s.fetch).issueDocument(issue())).toMatchObject({ ok: false, code: "lookup_incomplete" });
    s = stub(...auth, on("POST", "/documents/search", 200, { items: [at("doc-short", `אסמכתא: ${SHORT}`), at("doc-long", `Mexuz: ${REQ}`)], page: 1, pages: 1 }));
    expect(await provider(s.fetch).issueDocument(issue())).toMatchObject({ ok: true, document: { providerDocumentId: "doc-long" } });
    // one short match, but pages left unread past the limit: never answered as found
    s = stub(...auth, (call) =>
      call.url.endsWith("/documents/search")
        ? { status: 200, json: { items: (call.body as { page: number }).page === 1 ? [at("doc-one", `אסמכתא: ${SHORT}`)] : [R.receipt], page: (call.body as { page: number }).page, pages: 40 } }
        : undefined,
    );
    expect(await provider(s.fetch).issueDocument(issue())).toMatchObject({ ok: false, code: "lookup_incomplete" });
  });
});

describe("DOC-06: fields from Morning's OpenAPI spec", () => {
  it("DocumentVatType: every line exempt = 1, exempt and taxable mixed = 2, else 0", () => {
    expect(documentVatType([])).toBe(0);
    expect(documentVatType([{ vatExempt: false }, { vatExempt: false }])).toBe(0);
    expect(documentVatType([{ vatExempt: true }, { vatExempt: true }])).toBe(1);
    expect(documentVatType([{ vatExempt: true }, { vatExempt: false }])).toBe(2);
  });

  it("the document carries the document-level VAT type of its lines", async () => {
    const line = (vatExempt: boolean) => ({ description: "x", quantity: 1, unitPriceAgorot: 100, discountAgorot: 0, vatExempt });
    const bodyOf = async (lines: ReturnType<typeof line>[]) => {
      const s = stub(...auth, emptySearch, on("POST", "/documents", 200, R.taxInvoice));
      await provider(s.fetch).issueDocument(issue({ lines }));
      return s.calls.find((c) => c.method === "POST" && c.url === `${BASE}/documents`)?.body as Record<string, unknown>;
    };
    expect((await bodyOf([line(false)])).vatType).toBe(0);
    expect((await bodyOf([line(true), line(true)])).vatType).toBe(1);
    expect((await bodyOf([line(true), line(false)])).vatType).toBe(2);
  });

  it("the pull's search sends only the spec's fields, sorted by documentDate", async () => {
    const s = stub(...auth, emptySearch);
    await provider(s.fetch).listDocuments({ from: "2026-01-01", to: "2026-01-31", pageSize: 50, cursor: null });
    const body = s.calls.find((c) => c.url.endsWith("/documents/search"))?.body as Record<string, unknown>;
    expect(body).toEqual({ page: 1, pageSize: 50, fromDate: "2026-01-01", toDate: "2026-01-31", type: [300, 305, 320, 330, 400], sort: "documentDate" });
  });
});

describe("DOC-06, owner (477) ג: a request with no provider id is found by customer, day, type and total", () => {
  // a document of the request's customer, day, type and total, with nothing of the request on it
  const plain = (id: string, over: Record<string, unknown> = {}) => {
    const document: Record<string, unknown> = { ...R.taxInvoice, id, ...over };
    delete document.remarks;
    return document;
  };
  const posted = (s: ReturnType<typeof stub>) => s.calls.some((c) => c.method === "POST" && c.url === `${BASE}/documents`);
  const searchOf = (items: unknown[]) => on("POST", "/documents/search", 200, { items, page: 1, pages: 1 });

  it("exactly one match: the earlier try's document is answered, nothing is issued", async () => {
    const s = stub(...auth, searchOf([R.receipt, plain("doc-one")]), on("POST", "/documents", 200, R.taxInvoice));
    expect(await provider(s.fetch).issueDocument(issue({ idempotencyKey: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" }))).toMatchObject({ ok: true, document: { providerDocumentId: "doc-one" } });
    expect(posted(s)).toBe(false);
  });

  it("zero matches after the whole search: not found, so the issue goes out", async () => {
    const others = [
      plain("doc-amount", { amount: 119.01 }),
      // two days away (outside the day ± 1 a lookup reads)
      plain("doc-day", { documentDate: "2026-11-22" }),
      plain("doc-type", { type: 320 }),
      plain("doc-client", { amount: 119.01, client: { id: "cli-other", name: "אחר", accountingKey: "contact:22222222-2222-4222-8222-222222222222" } }),
    ];
    const s = stub(...auth, searchOf(others), on("POST", "/documents", 200, R.taxInvoice));
    expect(await provider(s.fetch).issueDocument(issue())).toMatchObject({ ok: true, document: { providerDocumentId: "doc-constructed-0001" } });
    expect(posted(s)).toBe(true);
    const t = stub(...auth, searchOf(others));
    expect(await provider(t.fetch, { cacheKey: "t" }).findDocument(REQ, { match: MATCH })).toEqual({ ok: false, kind: "refused", code: "not_found" });
  });

  it("two or more matches: lookup_incomplete, never a guess and never a new issue", async () => {
    const s = stub(...auth, searchOf([plain("doc-a"), plain("doc-b")]), on("POST", "/documents", 200, R.taxInvoice));
    expect(await provider(s.fetch).issueDocument(issue())).toEqual({ ok: false, kind: "retry", code: "lookup_incomplete" });
    expect(posted(s)).toBe(false);
    const t = stub(...auth, searchOf([plain("doc-a"), plain("doc-b")]));
    expect(await provider(t.fetch, { cacheKey: "t" }).findDocument(REQ, { match: MATCH })).toEqual({ ok: false, kind: "retry", code: "lookup_incomplete" });
  });

  it("a document already recorded here never counts: the other one is answered; only recorded ones = not found", async () => {
    const s = stub(...auth, searchOf([plain("doc-recorded"), plain("doc-ours")]));
    expect(await provider(s.fetch).issueDocument(issue(), { recordedIds: ["doc-recorded"] })).toMatchObject({ ok: true, document: { providerDocumentId: "doc-ours" } });
    const t = stub(...auth, searchOf([plain("doc-recorded")]), on("POST", "/documents", 200, R.taxInvoice));
    expect(await provider(t.fetch, { cacheKey: "t" }).issueDocument(issue(), { recordedIds: ["doc-recorded"] })).toMatchObject({ ok: true, document: { providerDocumentId: "doc-constructed-0001" } });
    expect(posted(t)).toBe(true);
    const u = stub(...auth, searchOf([plain("doc-recorded")]));
    expect(await provider(u.fetch, { cacheKey: "u" }).findDocument(REQ, { match: { ...MATCH, recordedIds: ["doc-recorded"] } })).toMatchObject({ code: "not_found" });
  });

  it("a search cut short (more than 10 pages) is lookup_incomplete, also when a match was seen", async () => {
    const s = stub(...auth, (call) => {
      if (call.url.endsWith("/documents/search")) {
        const page = (call.body as { page: number }).page;
        return { status: 200, json: { items: page === 1 ? [plain("doc-one")] : [R.receipt], page, pages: 11 } };
      }
    }, on("POST", "/documents", 200, R.taxInvoice));
    expect(await provider(s.fetch).issueDocument(issue())).toEqual({ ok: false, kind: "retry", code: "lookup_incomplete" });
    expect(posted(s)).toBe(false);
  });

  it("a document carrying another request's reference is never this request's", async () => {
    const other = { ...R.taxInvoice, id: "doc-other-request", remarks: "Mexuz: dddddddd-dddd-4ddd-8ddd-dddddddddddd" };
    const s = stub(...auth, searchOf([other]), on("POST", "/documents", 200, R.taxInvoice));
    expect(await provider(s.fetch).issueDocument(issue())).toMatchObject({ ok: true, document: { providerDocumentId: "doc-constructed-0001" } });
    expect(posted(s)).toBe(true);
  });

  it("an item it cannot read whose amount could be ours is a retry; another amount is skipped", async () => {
    const s = stub(...auth, searchOf([plain("doc-broken", { number: undefined })]), on("POST", "/documents", 200, R.taxInvoice));
    expect(await provider(s.fetch).issueDocument(issue())).toEqual({ ok: false, kind: "retry", code: "lookup_incomplete" });
    expect(posted(s)).toBe(false);
    const t = stub(...auth, searchOf([plain("doc-broken", { number: undefined, amount: 7 })]), on("POST", "/documents", 200, R.taxInvoice));
    expect(await provider(t.fetch, { cacheKey: "t" }).issueDocument(issue())).toMatchObject({ ok: true });
    expect(posted(t)).toBe(true);
  });

  it("not narrowed (no kept id): the customer is our ref (accountingKey) or this try's client id", async () => {
    const byKey = plain("doc-by-key", { client: { id: "cli-unknown", name: "x", accountingKey: "contact:11111111-1111-4111-8111-111111111111" } });
    const s = stub(...auth, searchOf([byKey]));
    expect(await provider(s.fetch).findDocument(REQ, { match: { ...MATCH, keptClientId: null } })).toMatchObject({ ok: true, document: { providerDocumentId: "doc-by-key" } });
    expect("clientId" in (s.calls.find((c) => c.url.endsWith("/documents/search"))?.body as Record<string, unknown>)).toBe(false);
    const byId = plain("doc-by-id", { client: { id: R.client.id, name: "x" } });
    const t = stub(...auth, searchOf([byId]));
    expect(await provider(t.fetch, { cacheKey: "t" }).issueDocument(issue())).toMatchObject({ ok: true, document: { providerDocumentId: "doc-by-id" } });
    // no customer known at all: a miss proves nothing
    const u = stub(...auth, emptySearch);
    expect(await provider(u.fetch, { cacheKey: "u" }).findDocument(REQ, { match: { ...MATCH, keptClientId: null, customerRef: null } })).toEqual({ ok: false, kind: "retry", code: "lookup_incomplete" });
  });

  it("without a match only an old reference is found, and a miss is never 'not found'", async () => {
    const s = stub(...auth, searchOf([plain("doc-one")]));
    expect(await provider(s.fetch).findDocument(REQ, { date: "2026-11-20" })).toEqual({ ok: false, kind: "retry", code: "lookup_incomplete" });
  });

  it("a credit: matched by its original's client, the day, the type and the total", async () => {
    const credit = (id: string, over: Record<string, unknown> = {}) => {
      const document: Record<string, unknown> = { ...R.credit, id, ...over };
      delete document.remarks;
      return document;
    };
    const request = {
      idempotencyKey: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      originalProviderDocumentId: "doc-constructed-0001",
      date: "2026-11-22",
      reason: "החזרה",
      lines: [{ description: "שירות", quantity: 1, unitPriceAgorot: 5000, discountAgorot: 0, vatExempt: false }],
      totals: { netAgorot: 5000, vatAgorot: 900, totalAgorot: 5900, rateBp: 1800, pricesIncludeVat: false },
    };
    const original = on("GET", "/documents/doc-constructed-0001", 200, R.taxInvoice);
    const s = stub(...auth, original, searchOf([credit("cr-one")]), on("POST", "/documents", 200, R.credit));
    expect(await provider(s.fetch).creditDocument(request)).toMatchObject({ ok: true, document: { providerDocumentId: "cr-one" } });
    expect(posted(s)).toBe(false);
    expect(s.calls.find((c) => c.url.endsWith("/documents/search"))?.body).toMatchObject({ fromDate: "2026-11-21", toDate: "2026-11-23" });
    const t = stub(...auth, original, searchOf([credit("cr-one"), credit("cr-two")]), on("POST", "/documents", 200, R.credit));
    expect(await provider(t.fetch, { cacheKey: "t" }).creditDocument(request)).toMatchObject({ code: "lookup_incomplete" });
    const u = stub(...auth, original, searchOf([credit("cr-recorded")]), on("POST", "/documents", 200, R.credit));
    expect(await provider(u.fetch, { cacheKey: "u" }).creditDocument(request, { recordedIds: ["cr-recorded"] })).toMatchObject({ ok: true, document: { providerDocumentId: "doc-constructed-0003" } });
    const body = u.calls.find((c) => c.method === "POST" && c.url === `${BASE}/documents`)?.body as Record<string, unknown>;
    expect("remarks" in body).toBe(false);
    expect(JSON.stringify(body)).not.toContain(request.idempotencyKey);
    // a late credit lookup reads the original's client first
    const v = stub(...auth, original, searchOf([credit("cr-one")]));
    const late = { type: "credit_invoice" as const, date: "2026-11-22", totalAgorot: 5900, customerRef: null, keptClientId: null, originalProviderDocumentId: "doc-constructed-0001", recordedIds: [] };
    expect(await provider(v.fetch, { cacheKey: "v" }).findDocument(request.idempotencyKey, { match: late })).toMatchObject({ ok: true, document: { providerDocumentId: "cr-one" } });
    const w = stub(...auth, on("GET", "/documents/doc-constructed-0001", 404, R.error), searchOf([]));
    expect(await provider(w.fetch, { cacheKey: "w" }).findDocument(request.idempotencyKey, { match: late })).toEqual({ ok: false, kind: "retry", code: "lookup_incomplete" });
  });

  it("the late lookup through the handler: one = recorded, none = not_at_provider, two or no match = lookup_incomplete", async () => {
    const lateWith = async (items: unknown[], match: Record<string, unknown> | undefined) => {
      clearMorningTokens();
      const s = stub(...auth, searchOf(items));
      const recorded: Record<string, unknown>[] = [];
      const handler = createInvoiceIssueHandler({
        provider: { name: "morning", connect: async () => ({ ok: true, provider: provider(s.fetch) }) },
        calls: {
          claim: async () => ({ request_id: REQ, provider: "morning", late: true, doc_date: "2026-11-20", ...(match ? { match } : {}) }),
          record: async (_j, r) => (recorded.push(r), { status: "issued" }),
        },
      });
      await handler({ id: "j", lease: "l", kind: "invoice.issue", organization_id: ORG, payload: {}, attempt: 2 });
      return { recorded: recorded[0], search: s.calls.find((c) => c.url.endsWith("/documents/search"))?.body as Record<string, unknown> };
    };
    const claimMatch = { type: "tax_invoice", date: "2026-11-20", total_agorot: 11800, customer_ref: MATCH.customerRef, kept_client_id: R.client.id, original_provider_document_id: null, recorded_ids: ["doc-recorded"] };
    const one = await lateWith([plain("doc-one"), plain("doc-recorded")], claimMatch);
    expect(one.recorded).toMatchObject({ ok: true, provider_document_id: "doc-one" });
    expect(one.search).toMatchObject({ fromDate: "2026-11-19", toDate: "2026-11-21" });
    expect("clientId" in one.search).toBe(false);
    expect((await lateWith([plain("doc-recorded")], claimMatch)).recorded).toEqual({ ok: false, code: "not_at_provider", final: true });
    expect((await lateWith([plain("doc-a"), plain("doc-b")], claimMatch)).recorded).toEqual({ ok: false, code: "lookup_incomplete", final: false });
    expect((await lateWith([plain("doc-one")], undefined)).recorded).toEqual({ ok: false, code: "lookup_incomplete", final: false });
  });

  it("the issue handler hands the claim's kept client and recorded ids to the pre-check", async () => {
    const s = stub(...auth, searchOf([plain("doc-recorded"), plain("doc-ours")]), on("POST", "/documents", 200, R.taxInvoice));
    const recorded: Record<string, unknown>[] = [];
    const handler = createInvoiceIssueHandler({
      provider: { name: "morning", connect: async () => ({ ok: true, provider: provider(s.fetch) }) },
      calls: {
        claim: async () => ({
          request_id: REQ,
          provider: "morning",
          request: { doc_type: "tax_invoice", doc_date: "2026-11-20", due_date: null, locale: "he", send_email: false, customer: { external_ref: MATCH.customerRef, name: "n", tax_id: null, address: null, email: null, is_business: false }, lines: [{ description: "x", quantity: 1, unit_price_agorot: 10000, discount_agorot: 0, vat_exempt: false }], totals: { net_agorot: 10000, vat_agorot: 1800, total_agorot: 11800, rate_bp: 1800, prices_include_vat: false } },
          provider_customer: { id: R.client.id, current: true },
          match: { type: "tax_invoice", date: "2026-11-20", total_agorot: 11800, customer_ref: MATCH.customerRef, kept_client_id: R.client.id, original_provider_document_id: null, recorded_ids: ["doc-recorded"] },
        }),
        record: async (_j, r) => (recorded.push(r), { status: "issued" }),
      },
    });
    await handler({ id: "j", lease: "l", kind: "invoice.issue", organization_id: ORG, payload: {}, attempt: 2 });
    expect(recorded[0]).toMatchObject({ ok: true, provider_document_id: "doc-ours" });
    expect(posted(s)).toBe(false);
  });
});

describe("DOC-06, lead's answers of 24 November 2026: rounding and the first try", () => {
  const plain = (id: string, over: Record<string, unknown> = {}) => {
    const document: Record<string, unknown> = { ...R.taxInvoice, id, ...over };
    delete document.remarks;
    return document;
  };
  const posted = (s: ReturnType<typeof stub>) => s.calls.some((c) => c.method === "POST" && c.url === `${BASE}/documents`);
  const searched = (s: ReturnType<typeof stub>) => s.calls.some((c) => c.url.endsWith("/documents/search"));
  const searchOf = (items: unknown[]) => on("POST", "/documents/search", 200, { items, page: 1, pages: 1 });

  it("a total 1..100 agorot from ours (same customer, day, type) is lookup_incomplete; 101 or more is not ours", async () => {
    // ours is 118.00
    for (const amount of [118.01, 117.99, 119, 117]) {
      clearMorningTokens();
      const s = stub(...auth, searchOf([plain("doc-near", { amount })]), on("POST", "/documents", 200, R.taxInvoice));
      expect(await provider(s.fetch).issueDocument(issue()), String(amount)).toEqual({ ok: false, kind: "retry", code: "lookup_incomplete" });
      expect(posted(s)).toBe(false);
    }
    for (const amount of [119.01, 116.99]) {
      clearMorningTokens();
      const s = stub(...auth, searchOf([plain("doc-far", { amount })]), on("POST", "/documents", 200, R.taxInvoice));
      expect(await provider(s.fetch).issueDocument(issue()), String(amount)).toMatchObject({ ok: true, document: { providerDocumentId: "doc-constructed-0001" } });
      expect(posted(s)).toBe(true);
    }
    // an exact one beside a near one: still never a guess
    const t = stub(...auth, searchOf([plain("doc-exact"), plain("doc-near", { amount: 118.5 })]));
    expect(await provider(t.fetch).findDocument(REQ, { match: MATCH })).toEqual({ ok: false, kind: "retry", code: "lookup_incomplete" });
    // a near one of another type, two days away, or already recorded, does not count
    const u = stub(...auth, searchOf([
      plain("doc-day", { amount: 118.01, documentDate: "2026-11-22" }),
      plain("doc-type", { amount: 118.01, type: 320 }),
      plain("doc-recorded", { amount: 118.01 }),
    ]));
    expect(await provider(u.fetch, { cacheKey: "u" }).findDocument(REQ, { match: { ...MATCH, keptClientId: null, recordedIds: ["doc-recorded"] } })).toEqual({ ok: false, kind: "refused", code: "not_found" });
  });

  it("a first try looks nothing up and issues; a later try looks first", async () => {
    const s = stub(...auth, searchOf([plain("doc-like-ours")]), on("POST", "/documents", 200, R.taxInvoice));
    expect(await provider(s.fetch).issueDocument(issue(), { earlierTry: false })).toMatchObject({ ok: true, document: { providerDocumentId: "doc-constructed-0001" } });
    expect(searched(s)).toBe(false);
    const t = stub(...auth, searchOf([plain("doc-like-ours")]), on("POST", "/documents", 200, R.taxInvoice));
    expect(await provider(t.fetch, { cacheKey: "t" }).issueDocument(issue(), { earlierTry: true })).toMatchObject({ ok: true, document: { providerDocumentId: "doc-like-ours" } });
    expect(posted(t)).toBe(false);
    // a credit too: the first try reads the original (its client) and posts
    const credit = {
      idempotencyKey: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", originalProviderDocumentId: "doc-constructed-0001", date: "2026-11-22", reason: "x",
      lines: [{ description: "שירות", quantity: 1, unitPriceAgorot: 5000, discountAgorot: 0, vatExempt: false }],
      totals: { netAgorot: 5000, vatAgorot: 900, totalAgorot: 5900, rateBp: 1800, pricesIncludeVat: false },
    };
    const u = stub(...auth, on("GET", "/documents/doc-constructed-0001", 200, R.taxInvoice), searchOf([]), on("POST", "/documents", 200, R.credit));
    expect(await provider(u.fetch, { cacheKey: "u" }).creditDocument(credit, { earlierTry: false })).toMatchObject({ ok: true });
    expect(searched(u)).toBe(false);
  });

  it("the handler: the first claim (attempt 1) never looks; attempt 2 looks; a late lookup always looks", async () => {
    const run = async (attempt: number) => {
      clearMorningTokens();
      const s = stub(...auth, searchOf([plain("doc-like-ours")]), on("POST", "/documents", 200, R.taxInvoice));
      const recorded: Record<string, unknown>[] = [];
      const handler = createInvoiceIssueHandler({
        provider: { name: "morning", connect: async () => ({ ok: true, provider: provider(s.fetch) }) },
        calls: {
          claim: async () => ({
            request_id: REQ,
            provider: "morning",
            request: { doc_type: "tax_invoice", doc_date: "2026-11-20", due_date: null, locale: "he", send_email: false, customer: { external_ref: MATCH.customerRef, name: "n", tax_id: null, address: null, email: null, is_business: false }, lines: [{ description: "x", quantity: 1, unit_price_agorot: 10000, discount_agorot: 0, vat_exempt: false }], totals: { net_agorot: 10000, vat_agorot: 1800, total_agorot: 11800, rate_bp: 1800, prices_include_vat: false } },
            provider_customer: { id: R.client.id, current: true },
            match: { type: "tax_invoice", date: "2026-11-20", total_agorot: 11800, customer_ref: MATCH.customerRef, kept_client_id: R.client.id, original_provider_document_id: null, recorded_ids: [] },
          }),
          record: async (_j, r) => (recorded.push(r), { status: "issued" }),
        },
      });
      await handler({ id: "j", lease: "l", kind: "invoice.issue", organization_id: ORG, payload: {}, attempt });
      return { recorded: recorded[0], searched: searched(s), posted: posted(s) };
    };
    expect(await run(1)).toMatchObject({ searched: false, posted: true, recorded: { ok: true, provider_document_id: "doc-constructed-0001" } });
    expect(await run(2)).toMatchObject({ searched: true, posted: false, recorded: { ok: true, provider_document_id: "doc-like-ours" } });
    // late: the claim's late answer, whatever the attempt number
    clearMorningTokens();
    const s = stub(...auth, searchOf([plain("doc-like-ours")]));
    const recorded: Record<string, unknown>[] = [];
    const handler = createInvoiceIssueHandler({
      provider: { name: "morning", connect: async () => ({ ok: true, provider: provider(s.fetch) }) },
      calls: {
        claim: async () => ({ request_id: REQ, provider: "morning", late: true, doc_date: "2026-11-20", match: { type: "tax_invoice", date: "2026-11-20", total_agorot: 11800, customer_ref: MATCH.customerRef, kept_client_id: R.client.id, original_provider_document_id: null, recorded_ids: [] } }),
        record: async (_j, r) => (recorded.push(r), { status: "issued" }),
      },
    });
    await handler({ id: "j", lease: "l", kind: "invoice.issue", organization_id: ORG, payload: {}, attempt: 1 });
    expect(recorded[0]).toMatchObject({ ok: true, provider_document_id: "doc-like-ours" });
  });
});

describe("DOC-06, independent review H2/M1/M2: when in doubt on a retry, lookup_incomplete", () => {
  const plain = (id: string, over: Record<string, unknown> = {}) => {
    const document: Record<string, unknown> = { ...R.taxInvoice, id, ...over };
    delete document.remarks;
    return document;
  };
  const posted = (s: ReturnType<typeof stub>) => s.calls.some((c) => c.method === "POST" && c.url === `${BASE}/documents`);
  const searchOf = (items: unknown[]) => on("POST", "/documents/search", 200, { items, page: 1, pages: 1 });
  const retry = (s: ReturnType<typeof stub>, over: Partial<IssueRequest> = {}, hints: { keptClientId?: string | null; recordedIds?: string[] } = {}) =>
    provider(s.fetch).issueDocument(issue(over), { earlierTry: true, ...hints });

  it("H2: a crash before the record, under a client id this try does not know and with no accountingKey: never a second issue", async () => {
    // the earlier try made client cli-crashed and the document, then died before the record; this try knows only its own id
    const lost = plain("doc-lost", { client: { id: "cli-crashed", name: "לקוח לדוגמה" } });
    const s = stub(...auth, searchOf([lost]), on("POST", "/documents", 200, R.taxInvoice));
    expect(await retry(s, { providerCustomerId: "cli-this-try" }, { keptClientId: null })).toEqual({ ok: false, kind: "retry", code: "lookup_incomplete" });
    expect(posted(s)).toBe(false);
    // the search was not narrowed, so Morning returned it at all
    expect("clientId" in (s.calls.find((c) => c.url.endsWith("/documents/search"))?.body as Record<string, unknown>)).toBe(false);
  });

  it("H2 / M2: an exact or near total of the same type whose customer is not proven ours is near: no client, another client", async () => {
    for (const item of [
      plain("doc-no-client", { client: undefined }),
      plain("doc-other-client", { client: { id: "cli-someone", name: "אחר" } }),
      plain("doc-other-key", { client: { id: "cli-someone", name: "אחר", accountingKey: "contact:22222222-2222-4222-8222-222222222222" } }),
      plain("doc-other-near", { amount: 118.4, client: { id: "cli-someone", name: "אחר" } }),
    ]) {
      clearMorningTokens();
      const s = stub(...auth, searchOf([item]), on("POST", "/documents", 200, R.taxInvoice));
      expect(await retry(s), String(item.id)).toEqual({ ok: false, kind: "retry", code: "lookup_incomplete" });
      expect(posted(s)).toBe(false);
    }
    // proven by the kept id or by our accountingKey: answered
    clearMorningTokens();
    const kept = stub(...auth, searchOf([plain("doc-kept", { client: { id: "cli-kept", name: "x" } })]));
    expect(await retry(kept, { providerCustomerId: "cli-this-try" }, { keptClientId: "cli-kept" })).toMatchObject({ ok: true, document: { providerDocumentId: "doc-kept" } });
    // a recorded one, another type or a total more than 100 agorot away: not ours, the issue goes out
    clearMorningTokens();
    const far = stub(...auth, searchOf([
      plain("doc-recorded", { client: { id: "cli-someone", name: "x" } }),
      plain("doc-type", { type: 400, client: { id: "cli-someone", name: "x" } }),
      plain("doc-far", { amount: 119.01, client: { id: "cli-someone", name: "x" } }),
    ]), on("POST", "/documents", 200, R.taxInvoice));
    expect(await retry(far, {}, { recordedIds: ["doc-recorded"] })).toMatchObject({ ok: true, document: { providerDocumentId: "doc-constructed-0001" } });
    expect(posted(far)).toBe(true);
  });

  it("M1: the day ± 1 is read; a proven exact total on the next or previous day is near; two days away is not ours", async () => {
    for (const day of ["2026-11-19", "2026-11-21"]) {
      clearMorningTokens();
      const s = stub(...auth, searchOf([plain("doc-adjacent", { documentDate: day })]), on("POST", "/documents", 200, R.taxInvoice));
      expect(await retry(s), day).toEqual({ ok: false, kind: "retry", code: "lookup_incomplete" });
      expect(posted(s)).toBe(false);
      expect(s.calls.find((c) => c.url.endsWith("/documents/search"))?.body).toMatchObject({ fromDate: "2026-11-19", toDate: "2026-11-21" });
    }
    clearMorningTokens();
    const s = stub(...auth, searchOf([plain("doc-two-days", { documentDate: "2026-11-22" })]), on("POST", "/documents", 200, R.taxInvoice));
    expect(await retry(s)).toMatchObject({ ok: true, document: { providerDocumentId: "doc-constructed-0001" } });
    // a late lookup: the same, never not_found on an adjacent day
    clearMorningTokens();
    const t = stub(...auth, searchOf([plain("doc-adjacent", { documentDate: "2026-11-21" })]));
    expect(await provider(t.fetch).findDocument(REQ, { match: MATCH })).toEqual({ ok: false, kind: "retry", code: "lookup_incomplete" });
  });

  it("H2 for credits: a credit of the same total whose client is not the original's is near", async () => {
    const request = {
      idempotencyKey: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", originalProviderDocumentId: "doc-constructed-0001", date: "2026-11-22", reason: "x",
      lines: [{ description: "שירות", quantity: 1, unitPriceAgorot: 5000, discountAgorot: 0, vatExempt: false }],
      totals: { netAgorot: 5000, vatAgorot: 900, totalAgorot: 5900, rateBp: 1800, pricesIncludeVat: false },
    };
    const unproven: Record<string, unknown> = { ...R.credit, id: "cr-unproven", client: { id: "cli-someone", name: "x" } };
    delete unproven.remarks;
    const s = stub(...auth, on("GET", "/documents/doc-constructed-0001", 200, R.taxInvoice), searchOf([unproven]), on("POST", "/documents", 200, R.credit));
    expect(await provider(s.fetch).creditDocument(request, { earlierTry: true })).toEqual({ ok: false, kind: "retry", code: "lookup_incomplete" });
    expect(posted(s)).toBe(false);
  });
});

describe("DOC-06, delta review L-1: only a plain first claim skips the lookup", () => {
  it("attempt 1 skips it; a missing, zero or odd attempt looks first (fail closed)", async () => {
    const plain: Record<string, unknown> = { ...R.taxInvoice, id: "doc-like-ours" };
    delete plain.remarks;
    const run = async (attempt: unknown) => {
      clearMorningTokens();
      const s = stub(...auth, on("POST", "/documents/search", 200, { items: [plain], page: 1, pages: 1 }), on("POST", "/documents", 200, R.taxInvoice));
      const handler = createInvoiceIssueHandler({
        provider: { name: "morning", connect: async () => ({ ok: true, provider: provider(s.fetch) }) },
        calls: {
          claim: async () => ({
            request_id: REQ,
            provider: "morning",
            request: { doc_type: "tax_invoice", doc_date: "2026-11-20", due_date: null, locale: "he", send_email: false, customer: { external_ref: MATCH.customerRef, name: "n", tax_id: null, address: null, email: null, is_business: false }, lines: [{ description: "x", quantity: 1, unit_price_agorot: 10000, discount_agorot: 0, vat_exempt: false }], totals: { net_agorot: 10000, vat_agorot: 1800, total_agorot: 11800, rate_bp: 1800, prices_include_vat: false } },
            provider_customer: { id: R.client.id, current: true },
            match: { type: "tax_invoice", date: "2026-11-20", total_agorot: 11800, customer_ref: MATCH.customerRef, kept_client_id: R.client.id, original_provider_document_id: null, recorded_ids: [] },
          }),
          record: async () => ({ status: "issued" }),
        },
      });
      await handler({ id: "j", lease: "l", kind: "invoice.issue", organization_id: ORG, payload: {}, attempt } as unknown as ClaimedJob);
      return s.calls.some((c) => c.url.endsWith("/documents/search"));
    };
    expect(await run(1)).toBe(false);
    for (const attempt of [undefined, 0, 2, Number.NaN, "1"]) expect(await run(attempt), String(attempt)).toBe(true);
  });
});

// DOC-06: the ONE module that knows Morning's (Green Invoice API v1) field names and shapes. The adapter (morning.ts) speaks
// only our contract (types.ts) and asks this module to turn it into Morning's JSON and back.
//
// Everything below was written from Morning's public description of its API, not from a captured sandbox answer. Each place
// marked "VERIFY AGAINST SANDBOX" is an assumption the owner's sandbox test must confirm before production; the list is in
// DOC-06's report. Nothing here invents an outcome silently: a field that is missing or of another shape makes the parser
// answer null (or "other"), never a guess.

import { createHash } from "node:crypto";

import type {
  AllocationOutcome,
  CreditRequest,
  InvoiceCustomer,
  InvoiceLine,
  InvoiceProduct,
  IssueRequest,
  ProviderDocument,
  ProviderDocumentType,
  ProviderFailure,
} from "./types";

// ---------------------------------------------------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------------------------------------------------

/**
 * OAuth 2.0 client credentials: POST /idp/v1/oauth/token on the API's host (not under /api/v1).
 * VERIFY AGAINST SANDBOX: that the token path sits on the same host as the API base.
 */
export function tokenUrl(base: string): string {
  return `${new URL(base).origin}/idp/v1/oauth/token`;
}

export const PATHS = {
  /** VERIFY AGAINST SANDBOX: the account check; answers the Morning business the key belongs to ({id, ...}) */
  businessMe: "/businesses/me",
  documents: "/documents",
  documentsSearch: "/documents/search",
  document: (id: string) => `/documents/${encodeURIComponent(id)}`,
  /** VERIFY AGAINST SANDBOX: the PDF links of a document ({he, en, origin}) */
  documentLinks: (id: string) => `/documents/${encodeURIComponent(id)}/download/links`,
  clients: "/clients",
  client: (id: string) => `/clients/${encodeURIComponent(id)}`,
  items: "/items",
  item: (id: string) => `/items/${encodeURIComponent(id)}`,
} as const;

// ---------------------------------------------------------------------------------------------------------------------
// Codes
// ---------------------------------------------------------------------------------------------------------------------

/** Morning's document type numbers (VERIFY AGAINST SANDBOX: 300 חשבון עסקה, 305, 320, 330, 400). */
export const DOCUMENT_TYPE_CODES: Record<ProviderDocumentType, number> = {
  proforma: 300,
  tax_invoice: 305,
  tax_invoice_receipt: 320,
  credit_invoice: 330,
  receipt: 400,
};
const TYPE_BY_CODE = new Map<number, ProviderDocumentType>(
  Object.entries(DOCUMENT_TYPE_CODES).map(([type, code]) => [code, type as ProviderDocumentType]),
);

/** Per income row. VERIFY AGAINST SANDBOX: 0 = price before VAT, 1 = price includes VAT, 2 = exempt. */
export const ROW_VAT = { beforeVat: 0, includesVat: 1, exempt: 2 } as const;
/** Per document. VERIFY AGAINST SANDBOX: 0 = by the rows / the business default. */
export const DOCUMENT_VAT_DEFAULT = 0;
/**
 * Payment line type on a receipt and an invoice-receipt. VERIFY AGAINST SANDBOX: 11 = "other". Our IssueRequest carries no
 * payment method, so one "other" line of the document's total is sent (an owner question in DOC-06's report).
 */
export const PAYMENT_TYPE_OTHER = 11;
/** VERIFY AGAINST SANDBOX: how a credit invoice links to the original it credits. */
export const CREDIT_LINK_TYPE = "link";

// ---------------------------------------------------------------------------------------------------------------------
// Our request id on the document (DOC-09)
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Morning has no idempotency key we know of (VERIFY AGAINST SANDBOX: an idempotency header or an external-id field would
 * replace this). Our request id is written into the document's `remarks` as "Mexuz: <id>", and findDocument searches for it,
 * so a retry looks the document up before it issues again. The line is visible on the document (an owner question).
 */
export const REQUEST_REF_FIELD = "remarks" as const;
const REF_PREFIX = "Mexuz: ";
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

export function requestRefText(idempotencyKey: string): string {
  return `${REF_PREFIX}${idempotencyKey}`;
}

export function requestRefOf(text: unknown): string | null {
  if (typeof text !== "string") return null;
  const at = text.indexOf(REF_PREFIX);
  if (at < 0) return null;
  const match = UUID.exec(text.slice(at + REF_PREFIX.length, at + REF_PREFIX.length + 36));
  return match && match.index === 0 ? match[0].toLowerCase() : null;
}

/** DOC-11's binding: the Morning business a key belongs to, as a SHA-256 (never the id itself in our database). */
export function morningAccountRef(businessId: string): string {
  return createHash("sha256").update(`morning-business:${businessId}`, "utf8").digest("hex");
}

// ---------------------------------------------------------------------------------------------------------------------
// Money
// ---------------------------------------------------------------------------------------------------------------------

/** Morning takes and answers amounts in shekels as decimals (VERIFY AGAINST SANDBOX); we keep integer agorot. */
export const toShekels = (agorot: number) => agorot / 100;
export function toAgorot(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  if (!Number.isFinite(n) || Math.abs(n) > 1e13) return null;
  return Math.round(n * 100);
}

// ---------------------------------------------------------------------------------------------------------------------
// Bodies we send
// ---------------------------------------------------------------------------------------------------------------------

function rowVat(vatExempt: boolean, pricesIncludeVat: boolean): number {
  return vatExempt ? ROW_VAT.exempt : pricesIncludeVat ? ROW_VAT.includesVat : ROW_VAT.beforeVat;
}

/**
 * Our lines as Morning income rows. A line's discount (off the line, before VAT) is sent as its own negative row right after
 * it, in the same VAT mode (VERIFY AGAINST SANDBOX: Morning accepts a negative row; else a per-row discount field).
 * The database worked out the totals; Morning works them out again from these rows, so a rounding difference is possible
 * (the adapter refuses nothing for it; an owner question).
 */
export function incomeRows(lines: InvoiceLine[], pricesIncludeVat: boolean): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  for (const line of lines) {
    const vatType = rowVat(line.vatExempt, pricesIncludeVat);
    rows.push({
      description: line.description,
      quantity: line.quantity,
      price: toShekels(line.unitPriceAgorot),
      currency: "ILS",
      vatType,
      ...(line.providerProductId ? { itemId: line.providerProductId } : {}),
    });
    if (line.discountAgorot > 0) {
      rows.push({ description: "הנחה", quantity: 1, price: -toShekels(line.discountAgorot), currency: "ILS", vatType });
    }
  }
  return rows;
}

export function documentBody(request: IssueRequest): Record<string, unknown> {
  const customer = request.customer;
  const needsPayment = request.type === "receipt" || request.type === "tax_invoice_receipt";
  return {
    type: DOCUMENT_TYPE_CODES[request.type],
    date: request.date,
    ...(request.dueDate && (request.type === "tax_invoice" || request.type === "proforma") ? { dueDate: request.dueDate } : {}),
    lang: request.locale,
    currency: "ILS",
    vatType: DOCUMENT_VAT_DEFAULT,
    [REQUEST_REF_FIELD]: requestRefText(request.idempotencyKey),
    // VERIFY AGAINST SANDBOX: that Morning emails the document only when the client carries emails and attachment is true
    attachment: request.sendEmail,
    client: {
      ...(request.providerCustomerId ? { id: request.providerCustomerId } : { add: true, accountingKey: customer.externalRef }),
      name: customer.name,
      ...(customer.taxId ? { taxId: customer.taxId } : {}),
      ...(customer.address ? { address: customer.address } : {}),
      emails: request.sendEmail && customer.email ? [customer.email] : [],
    },
    income: incomeRows(request.lines, request.totals.pricesIncludeVat),
    ...(needsPayment
      ? { payment: [{ type: PAYMENT_TYPE_OTHER, price: toShekels(request.totals.totalAgorot), currency: "ILS", date: request.date }] }
      : {}),
  };
}

/** A credit invoice against the original; the client is the original's (read back with getDocument before this). */
export function creditBody(request: CreditRequest, originalClient: { id: string | null; name: string | null }): Record<string, unknown> {
  return {
    type: DOCUMENT_TYPE_CODES.credit_invoice,
    date: request.date,
    lang: "he",
    currency: "ILS",
    vatType: DOCUMENT_VAT_DEFAULT,
    description: request.reason,
    [REQUEST_REF_FIELD]: requestRefText(request.idempotencyKey),
    linkedDocumentIds: [request.originalProviderDocumentId],
    linkType: CREDIT_LINK_TYPE,
    attachment: false,
    client: { ...(originalClient.id ? { id: originalClient.id } : {}), ...(originalClient.name ? { name: originalClient.name } : {}), emails: [] },
    income: incomeRows(request.lines, request.totals.pricesIncludeVat),
  };
}

/** VERIFY AGAINST SANDBOX: `accountingKey` holds our ref (DOC-11 matching reads it back as the customer's ref). */
export function clientBody(customer: InvoiceCustomer): Record<string, unknown> {
  return {
    name: customer.name,
    active: true,
    accountingKey: customer.externalRef,
    ...(customer.taxId ? { taxId: customer.taxId } : {}),
    ...(customer.address ? { address: customer.address } : {}),
    emails: customer.email ? [customer.email] : [],
  };
}

/** VERIFY AGAINST SANDBOX: item fields (catalogNum for our SKU; no unit field is sent). */
export function itemBody(product: InvoiceProduct): Record<string, unknown> {
  return {
    name: product.name,
    description: product.name,
    price: toShekels(product.priceAgorot),
    currency: "ILS",
    vatType: rowVat(product.vatExempt, product.priceIncludesVat),
    ...(product.sku ? { catalogNum: product.sku } : {}),
  };
}

/** One page of documents dated within the range, by document date. VERIFY AGAINST SANDBOX: field names and the type filter. */
export function searchBody(query: { from: string; to: string; page: number; pageSize: number }): Record<string, unknown> {
  return {
    page: query.page,
    pageSize: query.pageSize,
    fromDate: query.from,
    toDate: query.to,
    type: Object.values(DOCUMENT_TYPE_CODES),
    sort: "documentDate",
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Answers we read
// ---------------------------------------------------------------------------------------------------------------------

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);
const idText = (value: unknown): string | null => (typeof value === "number" && Number.isFinite(value) ? String(value) : text(value));
const day = (value: unknown): string | null => {
  const t = text(value);
  return t && /^\d{4}-\d{2}-\d{2}/.test(t) ? t.slice(0, 10) : null;
};

/** The OAuth answer: {access_token, expires_in} (standard), or the older {token, expires} shape. Seconds of life, at most an hour. */
export function parseToken(raw: unknown, nowMs: number): { token: string; expiresAtMs: number } | null {
  if (!isObject(raw)) return null;
  const token = text(raw.access_token) ?? text(raw.token);
  if (!token) return null;
  let lifeSec = 3600;
  if (typeof raw.expires_in === "number" && raw.expires_in > 0) lifeSec = raw.expires_in;
  else if (typeof raw.expires === "number" && raw.expires > nowMs / 1000) lifeSec = raw.expires - nowMs / 1000;
  return { token, expiresAtMs: nowMs + Math.min(lifeSec, 3600) * 1000 };
}

/** The Morning business the key belongs to. VERIFY AGAINST SANDBOX: GET /businesses/me answers {id, ...}. */
export function parseBusinessId(raw: unknown): string | null {
  return isObject(raw) ? idText(raw.id) : null;
}

export function parseId(raw: unknown): string | null {
  return isObject(raw) ? idText(raw.id) : null;
}

/**
 * DOC-10: the allocation outcome as Morning answers it. VERIFY AGAINST SANDBOX: the field name (`allocationNumber`, or under
 * `taxAuthority`) and how a refusal is told. A number of digits = allocated; a value that is not digits = failed
 * invalid_number; an explicit failure flag = failed other; nothing = not needed (Morning judged the threshold).
 */
export function parseAllocation(raw: Record<string, unknown>): AllocationOutcome {
  const nested = isObject(raw.taxAuthority) ? raw.taxAuthority : {};
  const value = raw.allocationNumber ?? nested.allocationNumber;
  if (value !== undefined && value !== null && value !== "") {
    const t = idText(value);
    return t && /^[0-9]{1,20}$/.test(t) ? { status: "allocated", number: t } : { status: "failed", code: "invalid_number" };
  }
  if (nested.error !== undefined || raw.allocationError !== undefined) return { status: "failed", code: "other" };
  return { status: "not_needed" };
}

/** One Morning document as our contract's document, or null when it is not one we can read (never a guess). */
export function parseDocument(raw: unknown): ProviderDocument | null {
  if (!isObject(raw)) return null;
  const id = idText(raw.id);
  const number = idText(raw.number);
  const code = typeof raw.type === "number" ? raw.type : typeof raw.type === "string" ? Number(raw.type) : NaN;
  const type = TYPE_BY_CODE.get(code);
  const date = day(raw.documentDate) ?? day(raw.date);
  const totalRaw = toAgorot(raw.amount);
  if (!id || !number || !type || !date || totalRaw === null) return null;
  // VERIFY AGAINST SANDBOX: a credit invoice's amounts may come negative; we keep them as positive amounts
  const sign = (n: number | null) => (n === null ? null : type === "credit_invoice" ? Math.abs(n) : n);
  const totalAgorot = sign(totalRaw) as number;
  const vat = sign(toAgorot(raw.vat));
  const netGiven = sign(toAgorot(raw.amountExcludeVat));
  const net = netGiven ?? (vat !== null ? totalAgorot - vat : null);
  const pairOk = vat !== null && net !== null && net + vat === totalAgorot;
  const rateRaw = typeof raw.vatRate === "number" ? raw.vatRate : null;
  const rateBp = rateRaw === null ? null : Math.round(rateRaw <= 1 ? rateRaw * 10000 : rateRaw * 100);
  const client = isObject(raw.client) ? raw.client : null;
  const emails = client && Array.isArray(client.emails) ? client.emails : [];
  return {
    providerDocumentId: id,
    type,
    number,
    date,
    totalAgorot,
    allocation: type === "tax_invoice" || type === "tax_invoice_receipt" ? parseAllocation(raw) : { status: "not_needed" },
    customerRef: client ? text(client.accountingKey) : null,
    netAgorot: pairOk ? net : null,
    vatAgorot: pairOk ? vat : null,
    rateBp: rateBp !== null && rateBp >= 0 && rateBp <= 10000 ? rateBp : null,
    dueDate: day(raw.dueDate),
    requestRef: requestRefOf(raw[REQUEST_REF_FIELD]),
    client: client
      ? {
          providerClientId: idText(client.id),
          name: text(client.name),
          taxId: text(client.taxId),
          email: text(emails[0]),
          phone: text(client.phone) ?? text(client.mobile),
        }
      : null,
  };
}

/** The client of a document (for a credit's body). */
export function documentClient(raw: unknown): { id: string | null; name: string | null } {
  const client = isObject(raw) && isObject(raw.client) ? raw.client : null;
  return { id: client ? idText(client.id) : null, name: client ? text(client.name) : null };
}

/** A search answer: {items, page, pages} (VERIFY AGAINST SANDBOX). */
export function parseSearchPage(raw: unknown): { items: unknown[]; page: number; pages: number } | null {
  if (!isObject(raw) || !Array.isArray(raw.items)) return null;
  const page = typeof raw.page === "number" ? raw.page : 1;
  const pages = typeof raw.pages === "number" ? raw.pages : page;
  return { items: raw.items, page, pages };
}

/** A PDF link: the Hebrew one, else the original. VERIFY AGAINST SANDBOX. */
export function parsePdfLink(raw: unknown): string | null {
  if (!isObject(raw)) return null;
  const url = text(raw.he) ?? text(raw.origin) ?? text(raw.en);
  return url && url.startsWith("https://") ? url : null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------------------------------

/**
 * A Morning HTTP failure as our ProviderFailure. Codes are short words only: never an id number, an amount or anything of a
 * customer (DOC-16). Morning's own `errorCode` numbers are not copied (VERIFY AGAINST SANDBOX: a closed map of the ones that
 * mean a refused allocation or a bad tax id would go here; until then they are "rejected").
 * - the token endpoint refusing the key: auth key_refused
 * - 401: auth token_refused; 403: auth forbidden
 * - 404: refused not_found; 409: refused conflict
 * - 408 / 429: retry throttled; 5xx: retry server_error
 * - any other 4xx: refused rejected
 */
export function failureFor(status: number, phase: "token" | "call"): ProviderFailure {
  if (phase === "token") {
    if (status === 400 || status === 401 || status === 403) return { ok: false, kind: "auth", code: "key_refused" };
  }
  if (status === 401) return { ok: false, kind: "auth", code: "token_refused" };
  if (status === 403) return { ok: false, kind: "auth", code: "forbidden" };
  if (status === 404) return { ok: false, kind: "refused", code: "not_found" };
  if (status === 409) return { ok: false, kind: "refused", code: "conflict" };
  if (status === 408 || status === 429) return { ok: false, kind: "retry", code: "throttled" };
  if (status >= 500) return { ok: false, kind: "retry", code: "server_error" };
  return { ok: false, kind: "refused", code: "rejected" };
}

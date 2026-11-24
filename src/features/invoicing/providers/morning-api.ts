// DOC-06: the ONE module that knows Morning's (Green Invoice API v1) field names and shapes. The adapter (morning.ts) speaks
// only our contract (types.ts) and asks this module to turn it into Morning's JSON and back.
//
// Everything below was written from Morning's public description of its API, not from a captured sandbox answer. Each place
// marked "VERIFY AGAINST SANDBOX" is an assumption the owner's sandbox test must confirm before production; the list is in
// DOC-06's report. Nothing here invents an outcome silently: a field that is missing or of another shape makes the parser
// answer null (or "other"), never a guess.

import { createHash } from "node:crypto";

import { ISRAELI_BANKS, OTHER_BANK } from "@/features/payments/cheques";

import type {
  AllocationOutcome,
  InvoicePayment,
  PaymentMethod,
  CreditRequest,
  InvoiceCustomer,
  InvoiceLine,
  InvoiceProduct,
  IssueRequest,
  ProviderDocument,
  ProviderDocumentType,
  ProviderFailure,
} from "./types";
import {
  MORNING_PRODUCTION_BASE,
  MORNING_PRODUCTION_TOKEN_URL,
  MORNING_SANDBOX_BASE,
  MORNING_SANDBOX_TOKEN_URL,
} from "./morning-env";

// ---------------------------------------------------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------------------------------------------------

/**
 * OAuth 2.0 client credentials (developers.morning.co/api): the token endpoint is on its own domain, one per environment
 * (sandbox api.sandbox.morning.dev, production api.morning.co), never on the API's host. Only the two known API bases have a
 * token endpoint; any other base is refused (a key never goes to an unknown host).
 */
export function tokenUrl(base: string): string {
  const b = base.replace(/\/+$/, "");
  if (b === MORNING_SANDBOX_BASE) return MORNING_SANDBOX_TOKEN_URL;
  if (b === MORNING_PRODUCTION_BASE) return MORNING_PRODUCTION_TOKEN_URL;
  throw new Error("morning: no token endpoint for this API base");
}

/**
 * Review L4: a provider id that goes into a path. Refused when it could change the path ("/", ".", "..", empty, control
 * characters or over 200 characters); encodeURIComponent then covers the rest.
 */
export function safePathId(id: string): string | null {
  return id !== "" && id !== "." && id !== ".." && id.length <= 200 && !/[/\\\u0000-\u001f\u007f]/.test(id) ? id : null;
}

/** Built only from an id safePathId accepted (morning.ts refuses the call otherwise). */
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
/**
 * Per document (Morning's OpenAPI spec, DocumentVatType): 0 = default (by the business type), 1 = exempt (every row VAT-free),
 * 2 = mixed (both exempt and taxable rows).
 */
export const DOCUMENT_VAT = { default: 0, exempt: 1, mixed: 2 } as const;

/** The document-level VAT type of these lines: all exempt = 1, exempt and taxable together = 2, else (none exempt, or no lines) 0. */
export function documentVatType(lines: readonly { vatExempt: boolean }[]): number {
  const exempt = lines.filter((line) => line.vatExempt).length;
  if (exempt === 0) return DOCUMENT_VAT.default;
  return exempt === lines.length ? DOCUMENT_VAT.exempt : DOCUMENT_VAT.mixed;
}

/**
 * Owner (501): a payment of method "other" is never sent to Morning. The issue action refuses it before the request is
 * queued (the person is told to change the payment's method), and the adapter refuses it again before any call.
 */
export type MorningPaymentMethod = Exclude<PaymentMethod, "other">;
export function morningSendsPaymentMethod(method: string): method is MorningPaymentMethod {
  return Object.hasOwn(PAYMENT_TYPES, method);
}

/**
 * Owner (478) ב: our payment methods as Morning's payment types (PaymentGroup in Morning's OpenAPI spec), from OUR payment
 * record: 1 cash, 2 cheque, 3 credit card, 4 bank transfer, 10 payment app. A standing order goes as a bank transfer (owner
 * (483) א); Bit / PayBox goes as a payment app with no appType (owner (501) א). "other" is never sent (owner (501)).
 */
export const PAYMENT_TYPES: Record<MorningPaymentMethod, number> = {
  cash: 1,
  cheque: 2,
  credit: 3,
  transfer: 4,
  standing_order: 4,
  bit_paybox: 10,
};
/** VERIFY AGAINST SANDBOX: how a credit invoice links to the original it credits. */
export const CREDIT_LINK_TYPE = "link";

// ---------------------------------------------------------------------------------------------------------------------
// Our request id on the document (DOC-09)
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Owner (477) ג, 24 November 2026: Morning's document has no field that is kept but not printed (the sandbox showed
 * `accountingKey`, `externalId`, `reference` and `internalRemarks` neither kept nor printed, and `remarks` printed), so NOTHING
 * of our request is written on a document any more: no remarks, no reference. A request with no provider id is found by what
 * its document would be (documentMatchVerdict, morning.ts lookup). The two forms written before, "Mexuz: <uuid>" and
 * "אסמכתא: <first 10 hex>", are still READ from `remarks`, so documents already issued with one (in the sandbox) are still
 * recognized as a request's own.
 */
export const REQUEST_REF_FIELD: string = "remarks";
const REF_PREFIX = "Mexuz: ";
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const SHORT_PREFIX = "אסמכתא: ";
const SHORT_LENGTH = 10;
const SHORT_REF = /^[0-9A-F]{10}(?![0-9A-Za-z])/;

/** The short reference of a request id, as documents issued before 021377 printed it (null when it is not a uuid). */
export function shortRequestRef(idempotencyKey: string): string | null {
  return UUID.test(idempotencyKey) ? idempotencyKey.replace(/-/g, "").slice(0, SHORT_LENGTH).toUpperCase() : null;
}

/**
 * The request reference a document carries: the full id of the old form ("Mexuz: <uuid>", lower case), else the 10-character
 * short ref of the new form ("אסמכתא: <REF>", upper case), else null.
 */
export function requestRefOf(text: unknown): string | null {
  if (typeof text !== "string") return null;
  const at = text.indexOf(REF_PREFIX);
  if (at >= 0) {
    const match = UUID.exec(text.slice(at + REF_PREFIX.length, at + REF_PREFIX.length + 36));
    if (match && match.index === 0) return match[0].toLowerCase();
  }
  const short = text.indexOf(SHORT_PREFIX);
  if (short < 0) return null;
  const match = SHORT_REF.exec(text.slice(short + SHORT_PREFIX.length));
  return match ? match[0] : null;
}

/**
 * The kind of a ref requestRefOf answered: "exact" for a full lower-case request id, "short" for exactly 10 upper-case hex
 * characters, else null. Mirrored by app.invoice_request_ref_kind (the pull's guard, migration _invoice_pull_short_ref.sql);
 * both read tests/unit/fixtures/request-ref-kinds.json.
 */
export function requestRefKind(ref: string | null): "exact" | "short" | null {
  if (ref === null) return null;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(ref)) return "exact";
  return /^[0-9A-F]{10}$/.test(ref) ? "short" : null;
}

/**
 * Whether a document's reference names this request: "exact" for the old form's full id, "short" for the new form's 10
 * characters (which another request could share: the lookup answers it only when it is the ONE such document), else null.
 */
export function requestRefMatch(ref: string | null, idempotencyKey: string): "exact" | "short" | null {
  const kind = requestRefKind(ref);
  if (kind === "exact") return ref === idempotencyKey.toLowerCase() ? "exact" : null;
  if (kind === "short") return ref === shortRequestRef(idempotencyKey) ? "short" : null;
  return null;
}

/** DOC-11's binding: the Morning business a key belongs to, as a SHA-256 (never the id itself in our database). */
export function morningAccountRef(environment: string, businessId: string): string {
  // the environment too (review M2): a sandbox key and a production key of the same business never share a ref
  return createHash("sha256").update(`morning-business:${environment}:${businessId}`, "utf8").digest("hex");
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

/**
 * Owner (502): Morning refuses a receipt whose cheque row has no `bankAccount` (sandbox, 24 November 2026: 400, errorCode
 * 2443). A cheque payment without an account number is never sent: the issue action refuses it before queueing
 * (MORNING_CHEQUE_ACCOUNT) and the adapter again (code cheque_account_missing).
 */
export function morningChequeAccountMissing(payment: Pick<InvoicePayment, "method" | "cheque">): boolean {
  return payment.method === "cheque" && !(payment.cheque?.account && /^\d{1,20}$/.test(payment.cheque.account));
}

/**
 * Owner (478) ב: the payment lines of a receipt from our payments, oldest first, each up to what is left of the document's
 * total (the payments may cover more). Checked in the sandbox (24 November 2026): chequeNum, bankName, bankBranch and
 * bankAccount on a cheque row; a cheque's line date is its due date.
 */
export function paymentRows(payments: InvoicePayment[], totalAgorot: number): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  let left = totalAgorot;
  for (const payment of payments) {
    if (left <= 0) break;
    // owner (501): issueDocument refused such a request before any call; never sent, never printed as something else
    if (!morningSendsPaymentMethod(payment.method)) throw new Error("morning: a payment of this method is never sent");
    // owner (502): issueDocument refused such a request before any call
    if (morningChequeAccountMissing(payment)) throw new Error("morning: a cheque is never sent without its account number");
    const amount = Math.min(left, payment.amountAgorot);
    if (amount <= 0) continue;
    left -= amount;
    rows.push({
      type: PAYMENT_TYPES[payment.method],
      price: toShekels(amount),
      currency: "ILS",
      date: payment.method === "cheque" && payment.cheque?.dueDate ? payment.cheque.dueDate : payment.date,
      ...(payment.method === "credit" && payment.installments && payment.installments > 1 ? { numPayments: payment.installments } : {}),
      ...(payment.method === "cheque" && payment.cheque
        ? {
            ...(payment.cheque.number ? { chequeNum: payment.cheque.number } : {}),
            ...(chequeBankValue(payment.cheque) ? { bankName: chequeBankValue(payment.cheque) } : {}),
            ...(payment.cheque.branch ? { bankBranch: payment.cheque.branch } : {}),
            ...(payment.cheque.account ? { bankAccount: payment.cheque.account } : {}),
          }
        : {}),
    });
  }
  return rows;
}

/**
 * Owner (482), 24 November 2026: Morning prints "בנק " before a cheque line's `bankName` (the sandbox printed "בנק בנק הפועלים"
 * for the full name and "בנק 12" for the code), so the line carries the bank's Hebrew name WITHOUT the word "בנק" ("הפועלים",
 * "לאומי", "הבינלאומי"), mapped from our bank code (ISRAELI_BANKS); a leading "הבנק " is removed too. A name that does not start with the word is sent whole. A bank of kind
 * "other" sends the name the person typed (`cheque_bank_name`), its leading "בנק " removed. "code" (our bank code) is kept as
 * a one-line switch.
 */
export const CHEQUE_BANK_VALUE: "code" | "name" = "name";

// review L4: "הבנק הבינלאומי" goes as "הבינלאומי" (a leading "הבנק " is the same word)
const BANK_WORD = /^ה?בנק(?:\s+|$)/;

/** A bank's name as Morning should get it: a leading "בנק " or "הבנק " removed and trimmed (null when nothing is left). */
export function morningBankName(name: string | null): string | null {
  if (name === null) return null;
  const stripped = name.trim().replace(BANK_WORD, "").trim();
  return stripped === "" ? null : stripped;
}

export function chequeBankValue(cheque: { bank: string | null; bankName: string | null }, mode: "code" | "name" = CHEQUE_BANK_VALUE): string | null {
  if (cheque.bank === null) return null;
  if (cheque.bank === OTHER_BANK) return morningBankName(cheque.bankName);
  if (mode === "code") return cheque.bank;
  const known = ISRAELI_BANKS.find((b) => b.code === cheque.bank);
  return known ? morningBankName(known.name) : cheque.bank;
}

/** Whether the payments cover the total (a receipt is never sent with less; nothing is made up). */
export function paymentsCover(payments: InvoicePayment[], totalAgorot: number): boolean {
  return payments.reduce((sum, p) => sum + Math.max(0, p.amountAgorot), 0) >= totalAgorot;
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
    vatType: documentVatType(request.lines),
    // owner (477) ג: no remarks and no reference of our request (Morning prints them); the lookup matches instead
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
    ...(needsPayment ? { payment: paymentRows(request.payments ?? [], request.totals.totalAgorot) } : {}),
  };
}

/** A credit invoice against the original; the client is the original's (read back with getDocument before this). */
export function creditBody(request: CreditRequest, originalClient: { id: string | null; name: string | null }): Record<string, unknown> {
  return {
    type: DOCUMENT_TYPE_CODES.credit_invoice,
    date: request.date,
    lang: "he",
    currency: "ILS",
    vatType: documentVatType(request.lines),
    description: request.reason,
    // owner (477) ג: no remarks and no reference of our request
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

/**
 * One page of documents dated within the range. Only fields of Morning's OpenAPI spec (SearchDocumentsRequest): page,
 * pageSize, fromDate, toDate, type and sort, where sort takes documentDate | dueDate | client and has no direction field
 * (there is no creationDate sort and no `order`). The pull and a lookup both read by document date; a lookup still reads the
 * whole search before it answers "not found" (morning.ts, review H1), so the order never decides its answer.
 */
export function searchBody(query: { from: string; to: string; page: number; pageSize: number; clientId?: string | null }): Record<string, unknown> {
  return {
    page: query.page,
    pageSize: query.pageSize,
    fromDate: query.from,
    toDate: query.to,
    type: [...new Set(Object.values(DOCUMENT_TYPE_CODES))],
    sort: "documentDate",
    // the spec's clientId filter: only when the request's provider customer is certainly known
    ...(query.clientId ? { clientId: query.clientId } : {}),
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

/**
 * A search answer: {items, page, pages} (VERIFY AGAINST SANDBOX). `pages` is null when Morning did not say how many pages
 * there are (delta review M-b: a full page without it is never taken as the last).
 */
export function parseSearchPage(raw: unknown): { items: unknown[]; page: number; pages: number | null } | null {
  if (!isObject(raw) || !Array.isArray(raw.items)) return null;
  const page = typeof raw.page === "number" ? raw.page : 1;
  const pages = typeof raw.pages === "number" ? raw.pages : null;
  return { items: raw.items, page, pages };
}

/**
 * Whether a page is the last one: Morning said so, or (no count) the page was not full.
 * VERIFY AGAINST SANDBOX: that Morning answers `pages`, and that it never caps the page size below what we ask without
 * saying so: a server-capped page without `pages` would look "not full" and be taken as the last page.
 */
export function isLastPage(parsed: { items: unknown[]; page: number; pages: number | null }, pageSize: number): boolean {
  return parsed.pages !== null ? parsed.page >= parsed.pages : parsed.items.length < pageSize;
}

/** Delta review M-b: the request ref of a RAW search item, read before the item is parsed. */
export function rawRequestRef(raw: unknown): string | null {
  return isObject(raw) ? requestRefOf(raw[REQUEST_REF_FIELD]) : null;
}

/**
 * Owner (477) ג: what an earlier try's document would be. `clientIds` are the provider customer ids this try knows for the
 * request's customer (the kept one, the one this try's upsert answered, a credit's original's); `customerRef` our ref as the
 * client's accountingKey. The search is never narrowed by client (independent review H2): a document made under a client id
 * this try does not know must still be seen.
 */
export type MatchCriteria = {
  type: ProviderDocumentType;
  date: string;
  totalAgorot: number;
  clientIds: ReadonlySet<string>;
  customerRef: string | null;
  recordedIds: ReadonlySet<string>;
};

/** Whether the criteria can tell a document is the request's at all (a customer is known); else a miss proves nothing. */
export const matchCanDecide = (criteria: MatchCriteria) => criteria.clientIds.size > 0 || criteria.customerRef !== null;

/** Lead, 24 November 2026: a total within this many agorot of ours may be ours rounded by Morning: never "not found". */
export const MATCH_NEAR_AGOROT = 100;

/** Whole days between two YYYY-MM-DD dates (null when either cannot be read). */
function daysApart(a: string, b: string): number | null {
  const x = Date.parse(`${a}T12:00:00Z`);
  const y = Date.parse(`${b}T12:00:00Z`);
  return Number.isNaN(x) || Number.isNaN(y) ? null : Math.round(Math.abs(x - y) / 86_400_000);
}

/**
 * Owner (477) ג, the lead's rules and the independent review (H2, M1, M2): one search item (the search covers the day ± 1)
 * against what the request's document would be. When in doubt on a retry the lookup answers lookup_incomplete, never
 * "not found":
 * - "match" ONLY for the same type, the same day and the same total with VAT (exact in agorot; a credit's amount as a
 *   positive amount), not recorded here, whose customer is PROVEN the request's: its client id is one this try knows, or its
 *   accountingKey is our ref;
 * - "near" for an item of the same type, not recorded here, on the day or a day next to it, whose total is exact or within
 *   1..100 agorot (MATCH_NEAR_AGOROT: Morning may round differently, owner (480) ג), that is not a "match" (another day, a
 *   near total, or a customer not proven ours: no client id, an unknown one, no matching accountingKey): a retry;
 * - "unreadable" for an item we cannot read whose amount could be ours: a retry;
 * - "no" otherwise. An item carrying a reference of another request is never the request's (the caller skips it).
 */
export function documentMatchVerdict(raw: unknown, criteria: MatchCriteria): "match" | "near" | "unreadable" | "no" {
  const document = parseDocument(raw);
  if (!document) {
    const amount = isObject(raw) ? toAgorot(raw.amount) : null;
    return amount === null || Math.abs(Math.abs(amount) - criteria.totalAgorot) <= MATCH_NEAR_AGOROT ? "unreadable" : "no";
  }
  if (document.type !== criteria.type) return "no";
  const apart = daysApart(document.date, criteria.date);
  if (apart === null || apart > 1) return "no";
  const off = Math.abs(document.totalAgorot - criteria.totalAgorot);
  if (off > MATCH_NEAR_AGOROT) return "no";
  if (criteria.recordedIds.has(document.providerDocumentId)) return "no";
  const clientId = document.client?.providerClientId ?? null;
  const ref = document.customerRef === null ? null : document.customerRef.toLowerCase();
  const proven =
    (clientId !== null && criteria.clientIds.has(clientId)) ||
    (ref !== null && criteria.customerRef !== null && ref === criteria.customerRef.toLowerCase());
  return proven && apart === 0 && off === 0 ? "match" : "near";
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

/**
 * DOC-06 (sandbox, 24 November 2026): creating a client Morning already has answers 400 with errorCode 1010 and the existing
 * client's id inside errorMessage. That id, only when the answer is exactly that and the message holds exactly one id-like
 * token that is not anywhere in what we sent (review M1: Morning may echo our own name, email or key into the message);
 * anything else is null (the old failure stands). The caller then reads the client and adopts it only by clientAdoptable.
 */
export const MORNING_CLIENT_EXISTS = 1010;
const ID_TOKEN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

export function existingClientId(status: number, json: unknown, sent?: unknown): string | null {
  if (status !== 400 || json === null || typeof json !== "object" || Array.isArray(json)) return null;
  const answer = json as Record<string, unknown>;
  const code = typeof answer.errorCode === "number" ? answer.errorCode : typeof answer.errorCode === "string" && /^\d{1,6}$/.test(answer.errorCode.trim()) ? Number(answer.errorCode.trim()) : NaN;
  if (code !== MORNING_CLIENT_EXISTS || typeof answer.errorMessage !== "string" || answer.errorMessage.length > 2000) return null;
  const ids = new Set((answer.errorMessage.match(ID_TOKEN) ?? []).map((id) => id.toLowerCase()));
  if (ids.size !== 1) return null;
  const [id] = ids;
  if (sent !== undefined && JSON.stringify(sent ?? null).toLowerCase().includes(id)) return null;
  return safePathId(id) === null ? null : id;
}

/**
 * Review M2: the existing client named by a 1010 answer is ours to take only when its accountingKey is empty or absent, or
 * equals the one we sent; a client keyed to anything else is another record's, and the old failure stands (no update).
 */
export function clientAdoptable(client: unknown, ourKey: unknown): boolean {
  if (client === null || typeof client !== "object" || Array.isArray(client)) return false;
  const key = (client as Record<string, unknown>).accountingKey;
  if (key === undefined || key === null || (typeof key === "string" && key.trim() === "")) return true;
  return typeof key === "string" && typeof ourKey === "string" && ourKey.trim() !== "" && key.trim() === ourKey.trim();
}

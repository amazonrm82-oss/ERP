// DOC-06: one interface for every invoice provider (Morning, iCount, SUMIT, EZcount, Rivhit, spec 6.6). A module that issues,
// reads or credits a document talks only to this interface; adding a provider is one adapter file plus one line in
// select.ts, and no module changes. Only the fake adapter exists until the owner chooses a provider (owner (270) (1) א).
//
// Money is integer agorot, quantities at most 3 decimals, dates YYYY-MM-DD in the business's zone. A provider never decides
// what the business owes: the database computes the totals (app.document_totals) and the adapter hands them on as they are.

/** The documents a provider issues from this system (spec 6.4). A credit invoice goes through creditDocument (DOC-14). */
export const ISSUABLE_DOCUMENT_TYPES = ["tax_invoice", "tax_invoice_receipt", "receipt", "proforma"] as const;
export type IssuableDocumentType = (typeof ISSUABLE_DOCUMENT_TYPES)[number];

/** Every type a provider may report (issue, credit, or a document made directly at the provider, DOC-11). */
export type ProviderDocumentType = IssuableDocumentType | "credit_invoice";

export type InvoiceLocale = "he" | "en";

/** The customer as the document names them (DOC-08 checked it before the provider is asked). */
export type InvoiceCustomer = {
  /** Our id (a contact, else a company): the provider keeps it so the next document finds the same customer (DOC-13). */
  externalRef: string;
  name: string;
  taxId: string | null;
  address: string | null;
  email: string | null;
  isBusiness: boolean;
};

/** Owner (410) ב: our product as the provider keeps it (DOC-13); nothing of a customer. */
export type InvoiceProduct = {
  /** Our id ("product:<id>"): the provider keeps it so the next document finds the same product */
  externalRef: string;
  name: string;
  sku: string | null;
  unit: string | null;
  priceAgorot: number;
  priceIncludesVat: boolean;
  vatExempt: boolean;
};

export type InvoiceLine = {
  /** Owner (410) ב: the provider's product id, when the line came from one of our products (made by upsertProduct) */
  providerProductId?: string | null;
  description: string;
  quantity: number;
  unitPriceAgorot: number;
  /** off the line, before VAT is worked out (as app.document_totals takes it) */
  discountAgorot: number;
  vatExempt: boolean;
};

export type InvoiceTotals = {
  netAgorot: number;
  vatAgorot: number;
  totalAgorot: number;
  rateBp: number;
  pricesIncludeVat: boolean;
};

/** Owner (478) ב: our payment a receipt or an invoice-receipt is for, as the claim read it again (the provider prints the method). */
export type PaymentMethod = "credit" | "transfer" | "cash" | "cheque" | "bit_paybox" | "standing_order" | "other";
export type InvoicePayment = {
  method: PaymentMethod;
  /** counted (refunds out) */
  amountAgorot: number;
  date: string;
  installments: number | null;
  /** bank: our bank code (ISRAELI_BANKS) or "other"; bankName: the typed name of an "other" bank; account: the cheque's
   *  account number (owner (502): Morning refuses a cheque row without it) */
  cheque: { number: string | null; bank: string | null; bankName: string | null; branch: string | null; account?: string | null; dueDate: string | null } | null;
};

/** DOC-06 (review M1): what every provider call may take; a call whose signal fired sends nothing more to the provider. */
export type CallOptions = { signal?: AbortSignal };

export type IssueRequest = {
  /**
   * DOC-09: one key per request. The same key twice (a double click, a retry after a network failure) answers the
   * document the first call made, never a second one.
   */
  idempotencyKey: string;
  type: IssuableDocumentType;
  date: string;
  dueDate: string | null;
  locale: InvoiceLocale;
  /** The provider emails the document to the customer (DOC-05 default, DOC-15). */
  sendEmail: boolean;
  customer: InvoiceCustomer;
  /**
   * DOC-13: the customer's id at the provider, from an earlier upsertCustomer made with these same details; null = the
   * provider finds the customer by `customer.externalRef` (the worker upserts first whenever the details changed).
   */
  providerCustomerId?: string | null;
  lines: InvoiceLine[];
  totals: InvoiceTotals;
  /** Owner (478) ב: the payments a receipt or an invoice-receipt is for (empty for other types) */
  payments?: InvoicePayment[];
};

/**
 * DOC-10: why a provider did not get an allocation number, as one code of a CLOSED list (the database keeps only these:
 * app.allocation_failure_codes(), constraint accounting_documents_allocation_failure_shape). An adapter maps its provider's
 * own errors onto them; anything it cannot place is "other". "invalid_number" is the system's own: the provider said it got
 * a number that is not digits.
 */
export const ALLOCATION_FAILURE_CODES = [
  "tax_authority_refused",
  "tax_authority_unavailable",
  "customer_tax_id",
  "business_not_authorized",
  "invalid_number",
  "other",
] as const;
export type AllocationFailureCode = (typeof ALLOCATION_FAILURE_CODES)[number];
export const isAllocationFailureCode = (value: unknown): value is AllocationFailureCode =>
  typeof value === "string" && (ALLOCATION_FAILURE_CODES as readonly string[]).includes(value);

/**
 * DOC-10: the allocation outcome of an issued document. Whether a document needs a number (the Tax Authority's threshold)
 * is the provider's call only (spec 6.7): the system never works it out, it keeps what the provider answered.
 */
export type AllocationOutcome =
  | { status: "allocated"; number: string }
  | { status: "failed"; code: AllocationFailureCode }
  | { status: "not_needed" };

/**
 * DOC-11: the customer a document names, as the provider holds them (only what matching needs). Every field may be null:
 * an adapter passes on what its provider answers and never guesses.
 */
export type ProviderDocumentClient = {
  /** The provider's own id of the customer (DOC-13 keeps it for customers we made there) */
  providerClientId: string | null;
  name: string | null;
  taxId: string | null;
  email: string | null;
  phone: string | null;
};

export type ProviderDocument = {
  providerDocumentId: string;
  type: ProviderDocumentType;
  number: string;
  date: string;
  totalAgorot: number;
  /** DOC-10: the Tax Authority's allocation number, its failure with a code, or none needed (the provider's word) */
  allocation: AllocationOutcome;
  /** The customer's ref as we sent it (DOC-11 matching), when the provider keeps it */
  customerRef: string | null;
  /** DOC-11: before VAT and the VAT, when the provider gives them (both or neither; net + vat = total) */
  netAgorot?: number | null;
  vatAgorot?: number | null;
  /** DOC-11: the VAT rate in basis points, when the provider gives it */
  rateBp?: number | null;
  /** DOC-11: the provider's due date (YYYY-MM-DD), when it keeps one; the system never works one out for a pulled document */
  dueDate?: string | null;
  /**
   * DOC-11: the idempotency key the document was issued with, when the provider keeps it (e.g. a remarks or external-id
   * field): a document this system asked for is recorded by invoice.issue, never by the pull
   */
  requestRef?: string | null;
  /** DOC-11: the customer as the provider holds them; null when the provider answers none */
  client?: ProviderDocumentClient | null;
};

/**
 * DOC-11 / DOC-12: one page of the documents a provider holds, by document date (both days inclusive, the business's
 * days). `cursor` is the adapter's own opaque paging token (null = the first page; at most 500 characters), so an adapter that
 * pages by number (Morning: page + pageSize) or by token fits the same call. Every type is listed, credit invoices included.
 */
export type ListDocumentsQuery = { from: string; to: string; cursor: string | null; pageSize: number };
export type DocumentsPage = { documents: ProviderDocument[]; nextCursor: string | null };

/**
 * Why a call did not succeed. `retry` = nothing is known to have happened at the provider (a timeout before the answer, a
 * throttle, a 5xx): the same request may be sent again with the same idempotency key. `refused` = the provider said no
 * (bad details, no permission); `auth` = the stored key was refused (the connection needs a new key, DOC-16).
 */
export type ProviderFailure = { ok: false; kind: "retry" | "refused" | "auth"; code: string };
export type ProviderResult<T> = ({ ok: true } & T) | ProviderFailure;

export type CreditRequest = {
  idempotencyKey: string;
  originalProviderDocumentId: string;
  date: string;
  reason: string;
  lines: InvoiceLine[];
  totals: InvoiceTotals;
};

/**
 * Owner (477) ג, 24 November 2026: nothing of our request is written on the document (Morning keeps no unprinted field), so a
 * request with no provider id (a crash, a timeout, a late request) is looked up by what its document would be: the customer,
 * the document's date (that day only), its type and its total with VAT (exact in agorot). A document is answered only when it
 * is the ONE such document and not already recorded here (`recordedIds`); two or more, or a search cut short, are a retry
 * (`lookup_incomplete`), never a guess. From the worker's claim (`match`, app.invoice_issue_match_of).
 */
export type DocumentMatch = {
  type: ProviderDocumentType;
  date: string;
  totalAgorot: number;
  /** our customer ref ("contact:<id>" / "company:<id>"), as the provider keeps it (Morning: the client's accountingKey) */
  customerRef: string | null;
  /** the provider's customer id kept for the request's customer (DOC-13): proves a document is the customer's (never narrows the search) */
  keptClientId: string | null;
  /** DOC-14: the original a credit is against (its client is the credit's client) */
  originalProviderDocumentId: string | null;
  /** provider document ids already known here for that customer, date and type: never answered */
  recordedIds: readonly string[];
};

/** Owner (477) ג: what the issue and credit pre-checks get from the claim beside the request itself. */
export type LookupHints = {
  keptClientId?: string | null;
  recordedIds?: readonly string[];
  /**
   * Lead, 24 November 2026: false = this is the request's FIRST try, so nothing of it can be at the provider yet and no lookup
   * runs (a document of the same customer, day, type and total is someone else's). Absent or true = an earlier try may have
   * reached the provider: the lookup runs first (the safe default).
   */
  earlierTry?: boolean;
};

/** DOC-06's interface. Every method answers a result; none throws on a provider's refusal. */
export interface InvoiceProvider {
  /** The provider code stored with each document (accounting_documents.provider, `^[a-z][a-z0-9_]{1,39}$`) */
  readonly name: string;
  /** DOC-05: the connection works (the key is accepted) */
  checkConnection(): Promise<ProviderResult<object>>;
  /**
   * DOC-13: the customer at the provider, made or updated; its id there. DOC-06: `knownId` is the provider id kept for this
   * customer (made with other details), so an adapter that cannot search by our ref updates it instead of making another.
   */
  upsertCustomer(customer: InvoiceCustomer, knownId?: string | null, options?: CallOptions): Promise<ProviderResult<{ providerCustomerId: string }>>;
  /** DOC-13 (owner (410) ב): the product at the provider, made or updated with our details; its id there (`knownId` as above) */
  upsertProduct(product: InvoiceProduct, knownId?: string | null, options?: CallOptions): Promise<ProviderResult<{ providerProductId: string }>>;
  /**
   * Owner (477) ג: `keptClientId` is the provider's customer id kept for the request's customer (a document carrying it is
   * proven the customer's; the search is never narrowed); `recordedIds` are the provider document ids already recorded here for that customer, date and type (never
   * answered as an earlier try's document).
   */
  issueDocument(request: IssueRequest, options?: CallOptions & LookupHints): Promise<ProviderResult<{ document: ProviderDocument }>>;
  getDocument(providerDocumentId: string, options?: CallOptions): Promise<ProviderResult<{ document: ProviderDocument }>>;
  /**
   * DOC-09: the document an earlier issueDocument made with this idempotency key, if any. A lookup only: it never issues.
   * Not found = `{ok: false, kind: "refused", code: "not_found"}`, ONLY when the whole search was read (review H1): a lookup
   * that could not read everything answers a retry. `match` (owner (477) ג): what the document would be (DocumentMatch); a
   * provider that writes no reference on its documents (Morning) answers "not found" only with it, never on a reference alone.
   * `date` (the document's date, when known) narrows a search without a match.
   */
  findDocument(
    idempotencyKey: string,
    options?: CallOptions & { date?: string | null; match?: DocumentMatch | null },
  ): Promise<ProviderResult<{ document: ProviderDocument }>>;
  /**
   * DOC-11 / DOC-12: one page of the documents dated within the range (sync and history). An adapter authenticates with the
   * business's own credentials (INT-02, decrypted only for the call), never a key shared by every business, and must bind those
   * credentials to ONE business (as CAP-11 binds a Meta page): the same provider account connected by two businesses never
   * pulls one business's documents into the other.
   */
  listDocuments(query: ListDocumentsQuery, options?: CallOptions): Promise<ProviderResult<DocumentsPage>>;
  /** DOC-14: a credit invoice that refers to the original */
  creditDocument(request: CreditRequest, options?: CallOptions & Pick<LookupHints, "recordedIds" | "earlierTry">): Promise<ProviderResult<{ document: ProviderDocument }>>;
  /** A link to the document's PDF at the provider, for a short time */
  pdfLink(providerDocumentId: string): Promise<ProviderResult<{ url: string }>>;
  /** DOC-11: a webhook's signature; false when it does not hold (the body is then never read further) */
  verifyWebhook(body: string, headers: Record<string, string | undefined>): Promise<boolean>;
}

/**
 * DOC-06: what the worker's claim answers for a provider that needs the business's own key (INT-02): the envelope and the
 * account ref the connection was made with, never a plain key. Null for the fake, or when nothing is stored.
 */
export type ProviderCredentials = { organizationId: string; envelope: string; accountRef: string; environment: string };

/**
 * DOC-06: where a worker gets the provider for one claimed job. A provider for every business (the fake) is its own source; a
 * per-business provider (Morning) is made for the job from its credentials, or refused (`auth` when the key is missing or
 * cannot be read).
 */
export type InvoiceProviderSource = {
  readonly name: string;
  connect(credentials: ProviderCredentials | null): Promise<ProviderResult<{ provider: InvoiceProvider }>>;
};

export function providerSource(provider: InvoiceProvider | InvoiceProviderSource): InvoiceProviderSource {
  if ("connect" in provider) return provider;
  return { name: provider.name, connect: async () => ({ ok: true, provider }) };
}

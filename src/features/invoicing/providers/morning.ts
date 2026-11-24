// DOC-06 (owner, 23 November 2026): the Morning (Green Invoice) adapter, the first real invoice provider. It speaks only the
// InvoiceProvider contract (types.ts); every Morning field name lives in morning-api.ts.
//
// Per business: it is made for ONE connection with that business's own API key (id + secret), decrypted in memory by the
// worker or the connect action (INT-02), never a key shared by businesses. The access token (OAuth 2.0 client credentials,
// an hour) is kept in this process's memory only, per connection, and dropped 5 minutes before it ends; it is never logged,
// stored or returned. On every new token the adapter asks Morning which business the key belongs to and compares it with the
// account ref the connection was made with (DOC-11's binding): another account = an auth failure, nothing is read or issued.
//
// DOC-09: Morning has no idempotency key we know of, so issueDocument and creditDocument first look for the document an
// earlier try made and answer it; only when the WHOLE search was read and nothing was found do they issue (review H1: a search
// cut short answers a retry, never "not found"). Owner (477) ג, 24 November 2026: nothing of our request is written on the
// document any more (Morning prints every field it keeps), so the lookup matches by customer, the document's date (that day
// only), type and total, and answers a document only when exactly ONE matches and it is not recorded here already; two or
// more = a retry (lookup_incomplete), never a guess and never a new issue. A reference written before (the old "Mexuz: <uuid>"
// or "אסמכתא: <10 hex>") is still read first. Review M1: every call takes the handler's AbortSignal; once it fired nothing more
// is sent (checked before every request), so a try the handler gave up on never posts a document after the next try began.

import type {
  CallOptions,
  CreditRequest,
  DocumentMatch,
  DocumentsPage,
  InvoiceCustomer,
  InvoiceProduct,
  InvoiceProvider,
  IssueRequest,
  ListDocumentsQuery,
  LookupHints,
  ProviderDocument,
  ProviderFailure,
  ProviderResult,
} from "./types";
import {
  clientBody,
  creditBody,
  documentBody,
  documentClient,
  documentMatchVerdict,
  failureFor,
  isLastPage,
  itemBody,
  matchCanDecide,
  type MatchCriteria,
  morningAccountRef,
  morningChequeAccountMissing,
  morningSendsPaymentMethod,
  parseBusinessId,
  parseDocument,
  clientAdoptable,
  existingClientId,
  parseId,
  parsePdfLink,
  parseSearchPage,
  parseToken,
  PATHS,
  rawRequestRef,
  requestRefMatch,
  paymentsCover,
  safePathId,
  searchBody,
  tokenUrl,
} from "./morning-api";

export const MORNING_PROVIDER = "morning";

export type MorningCredentials = { id: string; secret: string };

export type MorningOptions = {
  base: string;
  /** The Morning environment (morning-env.ts): part of the account ref (review M2) */
  environment: string;
  credentials: MorningCredentials;
  /** The connection's account ref; null only while connecting (the connect action learns it from account()) */
  expectedAccountRef: string | null;
  /** Keys the in-memory token (a hash of the connection and its envelope); never the secret itself */
  cacheKey: string;
  fetch?: typeof fetch;
  now?: () => number;
  /** Each HTTP call's own limit; the worker's handler has its own 10 s limit around a whole contract call */
  requestTimeoutMs?: number;
};

export type MorningInvoiceProvider = InvoiceProvider & {
  /** The account ref of the Morning business the key belongs to (the connect action keeps it with the envelope) */
  account(options?: CallOptions): Promise<ProviderResult<{ accountRef: string }>>;
  /** The in-memory token's key (review L3: a one-off check forgets its token) */
  readonly cacheKey: string;
  upsertCustomer(customer: InvoiceCustomer, knownId?: string | null, options?: CallOptions): Promise<ProviderResult<{ providerCustomerId: string }>>;
  upsertProduct(product: InvoiceProduct, knownId?: string | null, options?: CallOptions): Promise<ProviderResult<{ providerProductId: string }>>;
  /**
   * TEMP-DOC06-PROBE (owner (500) א): one raw call for the platform owner's sandbox probe (src/features/invoicing/probe/),
   * answering Morning's status and JSON as they came. Remove after DOC-06 sandbox checks are verified.
   */
  probeRequest(method: "GET" | "POST" | "PUT" | "DELETE", path: string, body: unknown, options?: CallOptions): Promise<ProbeAnswer | ProviderFailure>;
  /**
   * TEMP-DOC06-PROBE: a document's PDF by the https link Morning answered (no key or token is sent with it), only from
   * Morning's own hosts (probeHostAllowed), redirects followed by hand (each hop judged again, at most 3), at most 10 MB.
   */
  probeDownload(url: string, options?: CallOptions): Promise<ProbeDownload | ProviderFailure>;
};

/** TEMP-DOC06-PROBE: a raw answer (status and parsed JSON, null when the body was not JSON). */
export type ProbeAnswer = { ok: true; status: number; json: unknown };
/** TEMP-DOC06-PROBE: a download's outcome; `note` says why there are no bytes (a host refused, too large, a redirect loop). */
export type ProbeDownload = { status: number | null; bytes: Uint8Array | null; note?: string };

/** TEMP-DOC06-PROBE (review L6): the probe's calls, exact (method, path shape) pairs only. */
const PROBE_ID = "[A-Za-z0-9-]{1,64}";
const PROBE_CALLS: { method: "GET" | "POST" | "PUT" | "DELETE"; path: RegExp }[] = [
  { method: "POST", path: /^\/clients$/ },
  { method: "PUT", path: new RegExp(`^/clients/${PROBE_ID}$`) },
  { method: "DELETE", path: new RegExp(`^/clients/${PROBE_ID}$`) },
  { method: "POST", path: /^\/documents$/ },
  { method: "GET", path: new RegExp(`^/documents/${PROBE_ID}$`) },
  { method: "GET", path: new RegExp(`^/documents/${PROBE_ID}/download/links$`) },
];
export const probeCallAllowed = (method: string, path: string) => PROBE_CALLS.some((c) => c.method === method && c.path.test(path));

/** TEMP-DOC06-PROBE (review M1): Morning's own domains; a host is allowed when it IS one or ends with "." + one. */
const PROBE_PDF_DOMAINS = ["greeninvoice.co.il", "morning.co", "morning.dev"] as const;
export function probeHostAllowed(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return PROBE_PDF_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`));
}
export const PROBE_PDF_MAX_BYTES = 10 * 1024 * 1024;
const PROBE_MAX_REDIRECTS = 3;

type CachedToken = { token: string; expiresAtMs: number; accountRef: string };
const tokens = new Map<string, CachedToken>();
/** Dropped this long before Morning's own end, so a token is never used in its last minutes. */
const TOKEN_MARGIN_MS = 5 * 60 * 1000;
const LOOKUP_PAGES = 10;
const LOOKUP_PAGE_SIZE = 100;

/** Tests: forget every cached token. */
export function clearMorningTokens(): void {
  tokens.clear();
}

/** Review L3: the connect action's check leaves no token behind. */
export function forgetMorningToken(cacheKey: string): void {
  tokens.delete(cacheKey);
}

/** Review L3: tokens past their use are dropped whenever the map is read. */
function pruneTokens(nowMs: number): void {
  for (const [key, value] of tokens) {
    if (value.expiresAtMs - TOKEN_MARGIN_MS <= nowMs) tokens.delete(key);
  }
}

/** Tests: how many tokens are cached (never their values). */
export function morningTokenCount(): number {
  return tokens.size;
}

type Answer = { ok: true; json: unknown } | ProviderFailure;

const ABORTED: ProviderFailure = { ok: false, kind: "retry", code: "aborted" };
const INCOMPLETE: ProviderFailure = { ok: false, kind: "retry", code: "lookup_incomplete" };
const BAD_ID: ProviderFailure = { ok: false, kind: "refused", code: "bad_id" };

const addDays = (ms: number, days: number) => new Date(ms + days * 86_400_000).toISOString().slice(0, 10);

export function createMorningInvoiceProvider(options: MorningOptions): MorningInvoiceProvider {
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const timeoutMs = options.requestTimeoutMs ?? 9_000;
  const base = options.base.replace(/\/+$/, "");

  async function http(url: string, init: { method: string; token?: string; body?: unknown; signal?: AbortSignal }): Promise<{ status: number; json: unknown }> {
    const limit = AbortSignal.timeout(timeoutMs);
    const response = await doFetch(url, {
      method: init.method,
      headers: {
        Accept: "application/json",
        ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      signal: init.signal ? AbortSignal.any([limit, init.signal]) : limit,
      cache: "no-store",
    });
    let json: unknown = null;
    try {
      json = await response.json();
    } catch {
      json = null;
    }
    return { status: response.status, json };
  }

  /** A fresh or cached token, with the account it was checked against. A network failure throws (the handler's unreachable). */
  async function token(force: boolean, signal?: AbortSignal): Promise<ProviderResult<{ token: string; accountRef: string }>> {
    if (signal?.aborted) return ABORTED;
    pruneTokens(now());
    const cached = tokens.get(options.cacheKey);
    if (!force && cached && cached.expiresAtMs - TOKEN_MARGIN_MS > now()) {
      return { ok: true, token: cached.token, accountRef: cached.accountRef };
    }
    tokens.delete(options.cacheKey);
    const answer = await http(tokenUrl(base), {
      method: "POST",
      body: { grant_type: "client_credentials", client_id: options.credentials.id, client_secret: options.credentials.secret },
      signal,
    });
    if (answer.status < 200 || answer.status >= 300) return failureFor(answer.status, "token");
    const parsed = parseToken(answer.json, now());
    if (!parsed) return { ok: false, kind: "retry", code: "token_unreadable" };
    // DOC-11's binding: whose business this key is, checked on every new token
    if (signal?.aborted) return ABORTED;
    const me = await http(`${base}${PATHS.businessMe}`, { method: "GET", token: parsed.token, signal });
    if (me.status < 200 || me.status >= 300) return failureFor(me.status, "call");
    const businessId = parseBusinessId(me.json);
    if (!businessId) return { ok: false, kind: "retry", code: "account_unreadable" };
    const accountRef = morningAccountRef(options.environment, businessId);
    if (options.expectedAccountRef !== null && accountRef !== options.expectedAccountRef) {
      return { ok: false, kind: "auth", code: "account_mismatch" };
    }
    tokens.set(options.cacheKey, { token: parsed.token, expiresAtMs: parsed.expiresAtMs, accountRef });
    return { ok: true, token: parsed.token, accountRef };
  }

  /** One call with the token; a 401 drops the token and tries once more with a new one (nothing was done on a 401). */
  async function call(method: string, path: string | null, body: unknown, signal: AbortSignal | undefined): Promise<Answer> {
    return (await callAnswering(method, path, body, signal)).answer;
  }

  /** `call`, also handing back Morning's own failure answer (status and body), read only by the duplicate-client case. */
  async function callAnswering(
    method: string,
    path: string | null,
    body: unknown,
    signal: AbortSignal | undefined,
  ): Promise<{ answer: Answer; failed?: { status: number; json: unknown } }> {
    if (path === null) return { answer: BAD_ID };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const t = await token(attempt > 0, signal);
      if (!t.ok) return { answer: t };
      // review M1: nothing is sent once the handler gave up on this try
      if (signal?.aborted) return { answer: ABORTED };
      const answer = await http(`${base}${path}`, { method, token: t.token, body, signal });
      if (answer.status === 401 && attempt === 0) continue;
      if (answer.status < 200 || answer.status >= 300) return { answer: failureFor(answer.status, "call"), failed: { status: answer.status, json: answer.json } };
      return { answer: { ok: true, json: answer.json } };
    }
    return { answer: { ok: false, kind: "auth", code: "token_refused" } };
  }

  /**
   * DOC-09 / review H1, delta M-a, M-b: the document an earlier try made for this request. `not_found` ONLY when the last page
   * of the search was read in full; any failure on the way, a 404 included (the search's or /businesses/me's), a page cut
   * short, a missing page count on a full page, or a matching item that cannot be read answers a retry `lookup_incomplete` /
   * `answer_unreadable`, so a late lookup never ends `not_at_provider` on a guess and an issue never goes out on one.
   * Owner (477) ג: first a reference written before 021377 (the old full id answers at once; the short one only when it is the
   * ONE such document); then, with `criteria`, the ONE unrecorded document of the request's customer, day, type and total.
   * Without criteria that can decide (no customer known), a miss is never "not found".
   */
  async function lookup(
    idempotencyKey: string,
    range: { from: string; to: string },
    signal: AbortSignal | undefined,
    criteria: MatchCriteria | null,
    narrowClientId: string | null,
  ): Promise<ProviderResult<{ document: ProviderDocument }>> {
    // review M2: only a client id that could go in a path is sent as a filter (else the search is not narrowed)
    const client = narrowClientId === null ? null : safePathId(narrowClientId);
    const judged = criteria ? { ...criteria, narrowed: client !== null } : null;
    const shortMatches: unknown[] = [];
    const candidates: unknown[] = [];
    let unreadable = false;
    const answerOne = (item: unknown): ProviderResult<{ document: ProviderDocument }> => {
      const document = parseDocument(item);
      // it is there but cannot be read: never skipped (an issue would follow), a retry
      return document ? { ok: true, document } : { ok: false, kind: "retry", code: "answer_unreadable" };
    };
    for (let page = 1; page <= LOOKUP_PAGES; page += 1) {
      const answer = await call("POST", PATHS.documentsSearch, searchBody({ from: range.from, to: range.to, page, pageSize: LOOKUP_PAGE_SIZE, clientId: client }), signal);
      if (!answer.ok) return answer.code === "not_found" ? INCOMPLETE : answer;
      const parsed = parseSearchPage(answer.json);
      if (!parsed) return { ok: false, kind: "retry", code: "answer_unreadable" };
      for (const item of parsed.items) {
        const ref = rawRequestRef(item);
        const match = requestRefMatch(ref, idempotencyKey);
        if (match === "exact") return answerOne(item);
        if (match === "short") {
          shortMatches.push(item);
          continue;
        }
        // a document carrying another request's reference is that request's, never this one's
        if (ref !== null || judged === null) continue;
        const verdict = documentMatchVerdict(item, judged);
        if (verdict === "match") candidates.push(item);
        else if (verdict === "unreadable") unreadable = true;
      }
      if (shortMatches.length > 1) return INCOMPLETE;
      if (isLastPage(parsed, LOOKUP_PAGE_SIZE)) {
        if (shortMatches.length === 1) return answerOne(shortMatches[0]);
        // nothing on the document names the request: without a customer to match, a miss proves nothing
        if (judged === null || !matchCanDecide(judged)) return INCOMPLETE;
        if (unreadable || candidates.length > 1) return INCOMPLETE;
        if (candidates.length === 1) return answerOne(candidates[0]);
        return { ok: false, kind: "refused", code: "not_found" };
      }
    }
    return INCOMPLETE;
  }

  /** Owner (477) ג: the search of a match is that day only; without one, the day we sent ± 1 (review M2), else ~14 months. */
  const aroundRange = (date: string | null) => {
    const day = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(`${date}T12:00:00Z`) : NaN;
    return Number.isNaN(day) ? { from: addDays(now(), -400), to: addDays(now(), 31) } : { from: addDays(day, -1), to: addDays(day, 1) };
  };
  const dayRange = (date: string) => ({ from: date, to: date });

  /** A credit's client is its original's: read it (null when Morning answers no id). */
  async function originalClient(originalId: string, signal: AbortSignal | undefined): Promise<ProviderResult<{ id: string | null; name: string | null; ref: string | null }>> {
    const safe = safePathId(originalId);
    if (safe === null) return { ok: false, kind: "refused", code: "original_not_found" };
    const original = await call("GET", PATHS.document(safe), undefined, signal);
    if (!original.ok) return original.code === "not_found" ? { ok: false, kind: "refused", code: "original_not_found" } : original;
    const client = documentClient(original.json);
    return { ok: true, id: client.id, name: client.name, ref: parseDocument(original.json)?.customerRef ?? null };
  }

  /** Owner (477) ג: a late lookup's match, from the claim (a credit's client read from its original first). */
  async function lookupByMatch(idempotencyKey: string, match: DocumentMatch, signal: AbortSignal | undefined): Promise<ProviderResult<{ document: ProviderDocument }>> {
    let clientIds = new Set<string>(match.keptClientId ? [match.keptClientId] : []);
    let narrow = match.keptClientId;
    let customerRef = match.customerRef;
    if (match.type === "credit_invoice") {
      if (!match.originalProviderDocumentId) return INCOMPLETE;
      const original = await originalClient(match.originalProviderDocumentId, signal);
      // the original cannot be read: nothing says the credit is not there
      if (!original.ok) return original.code === "original_not_found" ? INCOMPLETE : original;
      clientIds = new Set(original.id ? [original.id] : []);
      narrow = original.id;
      customerRef = original.ref ?? customerRef;
    }
    const criteria: MatchCriteria = {
      type: match.type,
      date: match.date,
      totalAgorot: match.totalAgorot,
      clientIds,
      customerRef,
      recordedIds: new Set(match.recordedIds),
      narrowed: false,
    };
    return lookup(idempotencyKey, dayRange(match.date), signal, criteria, narrow);
  }

  async function issued(answer: Answer): Promise<ProviderResult<{ document: ProviderDocument }>> {
    if (!answer.ok) return answer;
    const document = parseDocument(answer.json);
    // the document may exist at Morning: never "refused"; the next try's lookup finds it by customer, day, type and total
    return document ? { ok: true, document } : { ok: false, kind: "retry", code: "answer_unreadable" };
  }

  async function upsert(
    path: string,
    one: (id: string) => string,
    body: Record<string, unknown>,
    knownId: string | null | undefined,
    signal: AbortSignal | undefined,
    takeExisting = false,
  ) {
    if (knownId) {
      const safe = safePathId(knownId);
      const updated = await call("PUT", safe === null ? null : one(safe), body, signal);
      if (updated.ok) return { ok: true as const, id: parseId(updated.json) ?? knownId };
      if (updated.code !== "not_found" && updated.code !== "bad_id") return updated;
    }
    const { answer: made, failed } = await callAnswering("POST", path, body, signal);
    if (!made.ok) {
      // sandbox, 24 November 2026: a client Morning already has answers 400 errorCode 1010 naming it. Review M1/M2: a token we
      // sent ourselves is never taken, and the named client is read first and taken only when its accountingKey is empty or
      // ours; then it is brought up to date by the normal update (once; never a second create). Anything else: the old failure
      const existing = takeExisting && failed ? existingClientId(failed.status, failed.json, body) : null;
      if (existing === null || existing === knownId) return made;
      const current = await call("GET", one(existing), undefined, signal);
      if (!current.ok || !clientAdoptable(current.json, body.accountingKey)) return made;
      const updated = await call("PUT", one(existing), body, signal);
      return updated.ok ? { ok: true as const, id: parseId(updated.json) ?? existing } : updated;
    }
    const id = parseId(made.json);
    return id ? { ok: true as const, id } : ({ ok: false, kind: "retry", code: "answer_unreadable" } as ProviderFailure);
  }

  return {
    name: MORNING_PROVIDER,
    cacheKey: options.cacheKey,
    async account(callOptions) {
      const t = await token(true, callOptions?.signal);
      return t.ok ? { ok: true, accountRef: t.accountRef } : t;
    },
    async checkConnection() {
      const t = await token(true, undefined);
      return t.ok ? { ok: true } : t;
    },
    async upsertCustomer(customer, knownId, callOptions) {
      const result = await upsert(PATHS.clients, PATHS.client, clientBody(customer), knownId, callOptions?.signal, true);
      return result.ok ? { ok: true, providerCustomerId: result.id } : result;
    },
    async upsertProduct(product, knownId, callOptions) {
      const result = await upsert(PATHS.items, PATHS.item, itemBody(product), knownId, callOptions?.signal);
      return result.ok ? { ok: true, providerProductId: result.id } : result;
    },
    async issueDocument(request: IssueRequest, callOptions?: CallOptions & LookupHints) {
      const signal = callOptions?.signal;
      // owner (501): a payment of method "other" is never sent to Morning (the action refused it already; checked again)
      if ((request.payments ?? []).some((payment) => !morningSendsPaymentMethod(payment.method))) {
        return { ok: false, kind: "refused", code: "payment_method_other" };
      }
      // owner (502): a cheque is never sent without its account number (Morning refuses the row; the action refused it already)
      if ((request.payments ?? []).some(morningChequeAccountMissing)) {
        return { ok: false, kind: "refused", code: "cheque_account_missing" };
      }
      // owner (478) ב: a receipt prints the payments it is for; never sent without them (nothing is made up)
      if ((request.type === "receipt" || request.type === "tax_invoice_receipt") && !paymentsCover(request.payments ?? [], request.totals.totalAgorot)) {
        return { ok: false, kind: "refused", code: "payment_missing" };
      }
      // owner (477) ג: the document an earlier try made, by the request's customer (narrowed to the kept client), day, type
      // and total; documents already recorded here are never taken
      const kept = callOptions?.keptClientId ?? null;
      const criteria: MatchCriteria = {
        type: request.type,
        date: request.date,
        totalAgorot: request.totals.totalAgorot,
        clientIds: new Set([kept, request.providerCustomerId ?? null].filter((id): id is string => typeof id === "string" && id !== "")),
        customerRef: request.customer.externalRef,
        recordedIds: new Set(callOptions?.recordedIds ?? []),
        narrowed: false,
      };
      const found = await lookup(request.idempotencyKey, dayRange(request.date), signal, criteria, kept);
      if (found.ok || found.code !== "not_found") return found;
      return issued(await call("POST", PATHS.documents, documentBody(request), signal));
    },
    async creditDocument(request: CreditRequest, callOptions?: CallOptions & { recordedIds?: readonly string[] }) {
      const signal = callOptions?.signal;
      // owner (477) ג: the credit's client is the original's; the lookup matches by it, the day, the type and the total
      const original = await originalClient(request.originalProviderDocumentId, signal);
      if (!original.ok) return original;
      const criteria: MatchCriteria = {
        type: "credit_invoice",
        date: request.date,
        totalAgorot: request.totals.totalAgorot,
        clientIds: new Set(original.id ? [original.id] : []),
        customerRef: original.ref,
        recordedIds: new Set(callOptions?.recordedIds ?? []),
        narrowed: false,
      };
      const found = await lookup(request.idempotencyKey, dayRange(request.date), signal, criteria, original.id);
      if (found.ok || found.code !== "not_found") return found;
      return issued(await call("POST", PATHS.documents, creditBody(request, { id: original.id, name: original.name }), signal));
    },
    async findDocument(idempotencyKey, callOptions) {
      const match = callOptions?.match ?? null;
      if (match) return lookupByMatch(idempotencyKey, match, callOptions?.signal);
      // no match: only a reference written before 021377 can be found, and a miss is never "not found"
      return lookup(idempotencyKey, aroundRange(callOptions?.date ?? null), callOptions?.signal, null, null);
    },
    async getDocument(providerDocumentId, callOptions) {
      const id = safePathId(providerDocumentId);
      return issued(await call("GET", id === null ? null : PATHS.document(id), undefined, callOptions?.signal));
    },
    async listDocuments(query: ListDocumentsQuery, callOptions?: CallOptions): Promise<ProviderResult<DocumentsPage>> {
      // the cursor is Morning's page number (morning-api.ts searchBody)
      const page = query.cursor && /^[0-9]{1,6}$/.test(query.cursor) ? Math.max(1, Number(query.cursor)) : 1;
      const size = Math.max(1, Math.min(query.pageSize, 100));
      const answer = await call("POST", PATHS.documentsSearch, searchBody({ from: query.from, to: query.to, page, pageSize: size }), callOptions?.signal);
      if (!answer.ok) return answer;
      const parsed = parseSearchPage(answer.json);
      if (!parsed) return { ok: false, kind: "retry", code: "answer_unreadable" };
      // a row of a type we do not keep, or one we cannot read, is left out here (the search asks for our types only)
      const documents = parsed.items.map(parseDocument).filter((d): d is ProviderDocument => d !== null);
      return { ok: true, documents, nextCursor: isLastPage(parsed, size) ? null : String(parsed.page + 1) };
    },
    async pdfLink(providerDocumentId) {
      const id = safePathId(providerDocumentId);
      const answer = await call("GET", id === null ? null : PATHS.documentLinks(id), undefined, undefined);
      if (!answer.ok) return answer;
      const url = parsePdfLink(answer.json);
      return url ? { ok: true, url } : { ok: false, kind: "refused", code: "no_pdf" };
    },
    async verifyWebhook() {
      // Morning's webhooks are out of DOC-06's scope: nothing it is shown is accepted
      return false;
    },
    // TEMP-DOC06-PROBE: remove after DOC-06 sandbox checks are verified (the probe page and these two go together)
    async probeRequest(method, path, body, callOptions) {
      const signal = callOptions?.signal;
      if (!probeCallAllowed(method, path)) return BAD_ID;
      const t = await token(false, signal);
      if (!t.ok) return t;
      if (signal?.aborted) return ABORTED;
      const answer = await http(`${base}${path}`, { method, token: t.token, body, signal });
      return { ok: true, status: answer.status, json: answer.json };
    },
    async probeDownload(url, callOptions) {
      // review M1: https on Morning's own hosts only, every hop judged again, the body read as a stream with a hard cap
      const judge = (raw: string, relativeTo?: URL): URL | ProbeDownload | ProviderFailure => {
        let parsed: URL;
        try {
          parsed = relativeTo ? new URL(raw, relativeTo) : new URL(raw);
        } catch {
          return BAD_ID;
        }
        if (parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "") return BAD_ID;
        if (!probeHostAllowed(parsed.hostname)) return { status: null, bytes: null, note: `host not allowed: ${parsed.hostname}` };
        return parsed;
      };
      let target = judge(url);
      const own = new AbortController();
      const limit = AbortSignal.timeout(timeoutMs);
      const signal = AbortSignal.any(callOptions?.signal ? [limit, own.signal, callOptions.signal] : [limit, own.signal]);
      for (let hop = 0; hop <= PROBE_MAX_REDIRECTS; hop += 1) {
        if (!(target instanceof URL)) return target;
        if (signal.aborted) return ABORTED;
        const response = await doFetch(target.toString(), { method: "GET", signal, cache: "no-store", redirect: "manual" });
        if (response.status >= 300 && response.status < 400) {
          const location = response.headers.get("location");
          await response.body?.cancel().catch(() => undefined);
          if (!location) return { status: response.status, bytes: null, note: "redirect without a location" };
          target = judge(location, target);
          continue;
        }
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          return { status: response.status, bytes: null };
        }
        const length = Number(response.headers.get("content-length") ?? "0");
        if (length > PROBE_PDF_MAX_BYTES || !response.body) {
          own.abort();
          return { status: response.status, bytes: null, note: length > PROBE_PDF_MAX_BYTES ? "larger than 10 MB" : "no body" };
        }
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > PROBE_PDF_MAX_BYTES) {
            own.abort();
            await reader.cancel().catch(() => undefined);
            return { status: response.status, bytes: null, note: "larger than 10 MB" };
          }
          chunks.push(value);
        }
        const bytes = new Uint8Array(total);
        let at = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, at);
          at += chunk.byteLength;
        }
        return { status: response.status, bytes };
      }
      return { status: null, bytes: null, note: "more than 3 redirects" };
    },
  };
}

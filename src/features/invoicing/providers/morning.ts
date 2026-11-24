// DOC-06 (owner, 23 November 2026): the Morning (Green Invoice) adapter, the first real invoice provider. It speaks only the
// InvoiceProvider contract (types.ts); every Morning field name lives in morning-api.ts.
//
// Per business: it is made for ONE connection with that business's own API key (id + secret), decrypted in memory by the
// worker or the connect action (INT-02), never a key shared by businesses. The access token (OAuth 2.0 client credentials,
// an hour) is kept in this process's memory only, per connection, and dropped 5 minutes before it ends; it is never logged,
// stored or returned. On every new token the adapter asks Morning which business the key belongs to and compares it with the
// account ref the connection was made with (DOC-11's binding): another account = an auth failure, nothing is read or issued.
//
// DOC-09: Morning has no idempotency key we know of, so issueDocument and creditDocument first look the request's id up
// (findDocument) and answer the document an earlier try made; only when the WHOLE search was read and nothing was found do
// they issue (review H1: a search cut short answers a retry, never "not found"). Our request id is written on the document
// (morning-api.ts, REQUEST_REF_FIELD). Review M1: every call takes the handler's AbortSignal; once it fired nothing more is
// sent (checked before every request), so a try the handler gave up on never posts a document after the next try began.

import type {
  CallOptions,
  CreditRequest,
  DocumentsPage,
  InvoiceCustomer,
  InvoiceProduct,
  InvoiceProvider,
  IssueRequest,
  ListDocumentsQuery,
  ProviderDocument,
  ProviderFailure,
  ProviderResult,
} from "./types";
import {
  clientBody,
  creditBody,
  documentBody,
  documentClient,
  failureFor,
  isLastPage,
  itemBody,
  morningAccountRef,
  morningSendsPaymentMethod,
  parseBusinessId,
  parseDocument,
  parseId,
  parsePdfLink,
  parseSearchPage,
  parseToken,
  PATHS,
  rawRequestRef,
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
  /** TEMP-DOC06-PROBE: a document's PDF by the https link Morning answered (no key or token is sent with it). */
  probeDownload(url: string, options?: CallOptions): Promise<{ status: number; bytes: Uint8Array | null } | ProviderFailure>;
};

/** TEMP-DOC06-PROBE: a raw answer (status and parsed JSON, null when the body was not JSON). */
export type ProbeAnswer = { ok: true; status: number; json: unknown };
const PROBE_PATH = /^\/(clients|documents)(\/[A-Za-z0-9-]{1,64}){0,1}(\/download\/links)?$/;
const PROBE_PDF_MAX_BYTES = 15 * 1024 * 1024;

type CachedToken = { token: string; expiresAtMs: number; accountRef: string };
const tokens = new Map<string, CachedToken>();
/** Dropped this long before Morning's own end, so a token is never used in its last minutes. */
const TOKEN_MARGIN_MS = 5 * 60 * 1000;
const LOOKUP_PAGES = 5;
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
    if (path === null) return BAD_ID;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const t = await token(attempt > 0, signal);
      if (!t.ok) return t;
      // review M1: nothing is sent once the handler gave up on this try
      if (signal?.aborted) return ABORTED;
      const answer = await http(`${base}${path}`, { method, token: t.token, body, signal });
      if (answer.status === 401 && attempt === 0) continue;
      if (answer.status < 200 || answer.status >= 300) return failureFor(answer.status, "call");
      return { ok: true, json: answer.json };
    }
    return { ok: false, kind: "auth", code: "token_refused" };
  }

  /**
   * DOC-09 / review H1, delta M-a, M-b: the document an earlier try made with this key. `not_found` ONLY when the last page
   * of the search was read in full; any failure on the way, a 404 included (the search's or /businesses/me's), a page cut
   * short, a missing page count on a full page, or a matching item that cannot be read answers a retry `lookup_incomplete` /
   * `answer_unreadable`, so a late lookup never ends `not_at_provider` on a guess and an issue never goes out on one.
   */
  async function lookup(
    idempotencyKey: string,
    range: { from: string; to: string },
    signal: AbortSignal | undefined,
  ): Promise<ProviderResult<{ document: ProviderDocument }>> {
    const key = idempotencyKey.toLowerCase();
    for (let page = 1; page <= LOOKUP_PAGES; page += 1) {
      const answer = await call("POST", PATHS.documentsSearch, searchBody({ from: range.from, to: range.to, page, pageSize: LOOKUP_PAGE_SIZE }), signal);
      if (!answer.ok) return answer.code === "not_found" ? INCOMPLETE : answer;
      const parsed = parseSearchPage(answer.json);
      if (!parsed) return { ok: false, kind: "retry", code: "answer_unreadable" };
      for (const item of parsed.items) {
        if (rawRequestRef(item) !== key) continue;
        const document = parseDocument(item);
        // it is there but cannot be read: never skipped (an issue would follow), a retry
        return document ? { ok: true, document } : { ok: false, kind: "retry", code: "answer_unreadable" };
      }
      if (isLastPage(parsed, LOOKUP_PAGE_SIZE)) return { ok: false, kind: "refused", code: "not_found" };
    }
    return INCOMPLETE;
  }

  /** A known date: that day (our own issue's pre-check); a late lookup: the document's date ± 31 days; none: ~14 months. */
  const dayRange = (date: string) => ({ from: date, to: date });
  const aroundRange = (date: string | null) => {
    const day = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(`${date}T12:00:00Z`) : NaN;
    return Number.isNaN(day) ? { from: addDays(now(), -400), to: addDays(now(), 31) } : { from: addDays(day, -31), to: addDays(day, 31) };
  };

  async function issued(answer: Answer): Promise<ProviderResult<{ document: ProviderDocument }>> {
    if (!answer.ok) return answer;
    const document = parseDocument(answer.json);
    // the document may exist at Morning: never "refused"; the next try's lookup finds it by our request id
    return document ? { ok: true, document } : { ok: false, kind: "retry", code: "answer_unreadable" };
  }

  async function upsert(path: string, one: (id: string) => string, body: Record<string, unknown>, knownId: string | null | undefined, signal: AbortSignal | undefined) {
    if (knownId) {
      const safe = safePathId(knownId);
      const updated = await call("PUT", safe === null ? null : one(safe), body, signal);
      if (updated.ok) return { ok: true as const, id: parseId(updated.json) ?? knownId };
      if (updated.code !== "not_found" && updated.code !== "bad_id") return updated;
    }
    const made = await call("POST", path, body, signal);
    if (!made.ok) return made;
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
      const result = await upsert(PATHS.clients, PATHS.client, clientBody(customer), knownId, callOptions?.signal);
      return result.ok ? { ok: true, providerCustomerId: result.id } : result;
    },
    async upsertProduct(product, knownId, callOptions) {
      const result = await upsert(PATHS.items, PATHS.item, itemBody(product), knownId, callOptions?.signal);
      return result.ok ? { ok: true, providerProductId: result.id } : result;
    },
    async issueDocument(request: IssueRequest, callOptions?: CallOptions) {
      const signal = callOptions?.signal;
      // owner (501): a payment of method "other" is never sent to Morning (the action refused it already; checked again)
      if ((request.payments ?? []).some((payment) => !morningSendsPaymentMethod(payment.method))) {
        return { ok: false, kind: "refused", code: "payment_method_other" };
      }
      // owner (478) ב: a receipt prints the payments it is for; never sent without them (nothing is made up)
      if ((request.type === "receipt" || request.type === "tax_invoice_receipt") && !paymentsCover(request.payments ?? [], request.totals.totalAgorot)) {
        return { ok: false, kind: "refused", code: "payment_missing" };
      }
      const found = await lookup(request.idempotencyKey, dayRange(request.date), signal);
      if (found.ok || found.code !== "not_found") return found;
      return issued(await call("POST", PATHS.documents, documentBody(request), signal));
    },
    async creditDocument(request: CreditRequest, callOptions?: CallOptions) {
      const signal = callOptions?.signal;
      const originalId = safePathId(request.originalProviderDocumentId);
      if (originalId === null) return { ok: false, kind: "refused", code: "original_not_found" };
      const found = await lookup(request.idempotencyKey, dayRange(request.date), signal);
      if (found.ok || found.code !== "not_found") return found;
      const original = await call("GET", PATHS.document(originalId), undefined, signal);
      if (!original.ok) return original.code === "not_found" ? { ok: false, kind: "refused", code: "original_not_found" } : original;
      return issued(await call("POST", PATHS.documents, creditBody(request, documentClient(original.json)), signal));
    },
    async findDocument(idempotencyKey, callOptions) {
      return lookup(idempotencyKey, aroundRange(callOptions?.date ?? null), callOptions?.signal);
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
      if (!PROBE_PATH.test(path)) return BAD_ID;
      const t = await token(false, signal);
      if (!t.ok) return t;
      if (signal?.aborted) return ABORTED;
      const answer = await http(`${base}${path}`, { method, token: t.token, body, signal });
      return { ok: true, status: answer.status, json: answer.json };
    },
    async probeDownload(url, callOptions) {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        return BAD_ID;
      }
      if (parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "") return BAD_ID;
      if (callOptions?.signal?.aborted) return ABORTED;
      const limit = AbortSignal.timeout(timeoutMs);
      const response = await doFetch(parsed.toString(), {
        method: "GET",
        signal: callOptions?.signal ? AbortSignal.any([limit, callOptions.signal]) : limit,
        cache: "no-store",
        redirect: "follow",
      });
      if (!response.ok) return { status: response.status, bytes: null };
      const length = Number(response.headers.get("content-length") ?? "0");
      if (length > PROBE_PDF_MAX_BYTES) return { status: response.status, bytes: null };
      const bytes = new Uint8Array(await response.arrayBuffer());
      return { status: response.status, bytes: bytes.byteLength > PROBE_PDF_MAX_BYTES ? null : bytes };
    },
  };
}

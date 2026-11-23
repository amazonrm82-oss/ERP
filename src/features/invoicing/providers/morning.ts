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
// (findDocument) and answer the document an earlier try made; only when none is found do they issue. Our request id is
// written on the document (morning-api.ts, REQUEST_REF_FIELD). A try whose answer was lost (a timeout after Morning took the
// document) is therefore found by the next try instead of issued twice; see the report for what is left (search lag).

import type {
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
  itemBody,
  morningAccountRef,
  parseBusinessId,
  parseDocument,
  parseId,
  parsePdfLink,
  parseSearchPage,
  parseToken,
  PATHS,
  searchBody,
  tokenUrl,
} from "./morning-api";

export const MORNING_PROVIDER = "morning";

export type MorningCredentials = { id: string; secret: string };

export type MorningOptions = {
  base: string;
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
  account(): Promise<ProviderResult<{ accountRef: string }>>;
  upsertCustomer(customer: InvoiceCustomer, knownId?: string | null): Promise<ProviderResult<{ providerCustomerId: string }>>;
  upsertProduct(product: InvoiceProduct, knownId?: string | null): Promise<ProviderResult<{ providerProductId: string }>>;
};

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

/** Tests: how many tokens are cached (never their values). */
export function morningTokenCount(): number {
  return tokens.size;
}

type Answer = { ok: true; json: unknown } | ProviderFailure;

const addDays = (ms: number, days: number) => new Date(ms + days * 86_400_000).toISOString().slice(0, 10);

export function createMorningInvoiceProvider(options: MorningOptions): MorningInvoiceProvider {
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const timeoutMs = options.requestTimeoutMs ?? 9_000;
  const base = options.base.replace(/\/+$/, "");

  async function http(url: string, init: { method: string; token?: string; body?: unknown }): Promise<{ status: number; json: unknown }> {
    const response = await doFetch(url, {
      method: init.method,
      headers: {
        Accept: "application/json",
        ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      signal: AbortSignal.timeout(timeoutMs),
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
  async function token(force = false): Promise<ProviderResult<{ token: string; accountRef: string }>> {
    const cached = tokens.get(options.cacheKey);
    if (!force && cached && cached.expiresAtMs - TOKEN_MARGIN_MS > now()) {
      return { ok: true, token: cached.token, accountRef: cached.accountRef };
    }
    tokens.delete(options.cacheKey);
    const answer = await http(tokenUrl(base), {
      method: "POST",
      body: { id: options.credentials.id, secret: options.credentials.secret, grant_type: "client_credentials" },
    });
    if (answer.status < 200 || answer.status >= 300) return failureFor(answer.status, "token");
    const parsed = parseToken(answer.json, now());
    if (!parsed) return { ok: false, kind: "retry", code: "token_unreadable" };
    // DOC-11's binding: whose business this key is, checked on every new token
    const me = await http(`${base}${PATHS.businessMe}`, { method: "GET", token: parsed.token });
    if (me.status < 200 || me.status >= 300) return failureFor(me.status, "call");
    const businessId = parseBusinessId(me.json);
    if (!businessId) return { ok: false, kind: "retry", code: "account_unreadable" };
    const accountRef = morningAccountRef(businessId);
    if (options.expectedAccountRef !== null && accountRef !== options.expectedAccountRef) {
      return { ok: false, kind: "auth", code: "account_mismatch" };
    }
    tokens.set(options.cacheKey, { token: parsed.token, expiresAtMs: parsed.expiresAtMs, accountRef });
    return { ok: true, token: parsed.token, accountRef };
  }

  /** One call with the token; a 401 drops the token and tries once more with a new one (nothing was done on a 401). */
  async function call(method: string, path: string, body?: unknown): Promise<Answer> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const t = await token(attempt > 0);
      if (!t.ok) return t;
      const answer = await http(`${base}${path}`, { method, token: t.token, body });
      if (answer.status === 401 && attempt === 0) continue;
      if (answer.status < 200 || answer.status >= 300) return failureFor(answer.status, "call");
      return { ok: true, json: answer.json };
    }
    return { ok: false, kind: "auth", code: "token_refused" };
  }

  async function lookup(idempotencyKey: string, date: string | null): Promise<ProviderResult<{ document: ProviderDocument }>> {
    const key = idempotencyKey.toLowerCase();
    // a known date narrows the search to that day; without one (a late lookup) about 14 months back to a month ahead
    const from = date ?? addDays(now(), -400);
    const to = date ?? addDays(now(), 31);
    for (let page = 1; page <= LOOKUP_PAGES; page += 1) {
      const answer = await call("POST", PATHS.documentsSearch, searchBody({ from, to, page, pageSize: LOOKUP_PAGE_SIZE }));
      if (!answer.ok) return answer;
      const parsed = parseSearchPage(answer.json);
      if (!parsed) return { ok: false, kind: "retry", code: "answer_unreadable" };
      for (const item of parsed.items) {
        const document = parseDocument(item);
        if (document && document.requestRef === key) return { ok: true, document };
      }
      if (parsed.page >= parsed.pages) break;
    }
    return { ok: false, kind: "refused", code: "not_found" };
  }

  async function issued(answer: Answer): Promise<ProviderResult<{ document: ProviderDocument }>> {
    if (!answer.ok) return answer;
    const document = parseDocument(answer.json);
    // the document may exist at Morning: never "refused"; the next try's lookup finds it by our request id
    return document ? { ok: true, document } : { ok: false, kind: "retry", code: "answer_unreadable" };
  }

  async function upsert(path: string, one: (id: string) => string, body: Record<string, unknown>, knownId: string | null | undefined) {
    if (knownId) {
      const updated = await call("PUT", one(knownId), body);
      if (updated.ok) return { ok: true as const, id: parseId(updated.json) ?? knownId };
      if (updated.code !== "not_found") return updated;
    }
    const made = await call("POST", path, body);
    if (!made.ok) return made;
    const id = parseId(made.json);
    return id ? { ok: true as const, id } : ({ ok: false, kind: "retry", code: "answer_unreadable" } as ProviderFailure);
  }

  return {
    name: MORNING_PROVIDER,
    async account() {
      const t = await token(true);
      return t.ok ? { ok: true, accountRef: t.accountRef } : t;
    },
    async checkConnection() {
      const t = await token(true);
      return t.ok ? { ok: true } : t;
    },
    async upsertCustomer(customer, knownId) {
      const result = await upsert(PATHS.clients, PATHS.client, clientBody(customer), knownId);
      return result.ok ? { ok: true, providerCustomerId: result.id } : result;
    },
    async upsertProduct(product, knownId) {
      const result = await upsert(PATHS.items, PATHS.item, itemBody(product), knownId);
      return result.ok ? { ok: true, providerProductId: result.id } : result;
    },
    async issueDocument(request: IssueRequest) {
      const found = await lookup(request.idempotencyKey, request.date);
      if (found.ok || found.code !== "not_found") return found;
      return issued(await call("POST", PATHS.documents, documentBody(request)));
    },
    async creditDocument(request: CreditRequest) {
      const found = await lookup(request.idempotencyKey, request.date);
      if (found.ok || found.code !== "not_found") return found;
      const original = await call("GET", PATHS.document(request.originalProviderDocumentId));
      if (!original.ok) return original.code === "not_found" ? { ok: false, kind: "refused", code: "original_not_found" } : original;
      return issued(await call("POST", PATHS.documents, creditBody(request, documentClient(original.json))));
    },
    async findDocument(idempotencyKey) {
      return lookup(idempotencyKey, null);
    },
    async getDocument(providerDocumentId) {
      return issued(await call("GET", PATHS.document(providerDocumentId)));
    },
    async listDocuments(query: ListDocumentsQuery): Promise<ProviderResult<DocumentsPage>> {
      // the cursor is Morning's page number (morning-api.ts searchBody)
      const page = query.cursor && /^[0-9]{1,6}$/.test(query.cursor) ? Math.max(1, Number(query.cursor)) : 1;
      const size = Math.max(1, Math.min(query.pageSize, 100));
      const answer = await call("POST", PATHS.documentsSearch, searchBody({ from: query.from, to: query.to, page, pageSize: size }));
      if (!answer.ok) return answer;
      const parsed = parseSearchPage(answer.json);
      if (!parsed) return { ok: false, kind: "retry", code: "answer_unreadable" };
      // a row of a type we do not keep, or one we cannot read, is left out here (the search asks for our types only)
      const documents = parsed.items.map(parseDocument).filter((d): d is ProviderDocument => d !== null);
      return { ok: true, documents, nextCursor: parsed.page < parsed.pages ? String(parsed.page + 1) : null };
    },
    async pdfLink(providerDocumentId) {
      const answer = await call("GET", PATHS.documentLinks(providerDocumentId));
      if (!answer.ok) return answer;
      const url = parsePdfLink(answer.json);
      return url ? { ok: true, url } : { ok: false, kind: "refused", code: "no_pdf" };
    },
    async verifyWebhook() {
      // Morning's webhooks are out of DOC-06's scope: nothing it is shown is accepted
      return false;
    },
  };
}

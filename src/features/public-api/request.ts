// API-02 / API-03: the pure part of a public API request (no database, no secrets): the key's shape, the list's query, the
// JSON body, the Idempotency-Key header, and the error answers the route gives before the database. Unit-tested in
// tests/unit/public-api.test.ts.

import { API_FILTER_FIELDS, API_LIST_PARAMS, API_MAX_LIMIT, API_SORTS, type ApiObject } from "./fields";

/** The token API-01 makes: mxz_live_ + 43 base64url characters. Anything else is refused before the database. */
const TOKEN = /^mxz_live_[A-Za-z0-9_-]{43}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_KEY = /^[!-~]{1,255}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

/** The largest body the API reads (a record with its custom fields fits many times over). */
export const API_MAX_BODY_BYTES = 64 * 1024;

export type ApiError = { status: number; code: string; message: string };

export const apiError = (status: number, code: string, message: string): ApiError => ({ status, code, message });

export const UNAUTHORIZED = apiError(401, "unauthorized", "A valid API key is required.");

/** The key from "Authorization: Bearer mxz_live_…", or null (no detail is given back either way). */
export function bearerToken(header: string | null): string | null {
  if (!header) return null;
  const match = /^Bearer[ ]+(\S+)$/i.exec(header.trim());
  if (!match || !TOKEN.test(match[1])) return null;
  return match[1];
}

export function isRecordId(value: string): boolean {
  return UUID.test(value);
}

/** The Idempotency-Key header: absent = null; present but malformed = an error. */
export function idempotencyKey(header: string | null): { ok: true; value: string | null } | { ok: false; error: ApiError } {
  if (header === null) return { ok: true, value: null };
  if (!IDEMPOTENCY_KEY.test(header)) {
    return { ok: false, error: apiError(400, "invalid_idempotency_key", "Idempotency-Key is 1 to 255 printable ASCII characters.") };
  }
  return { ok: true, value: header };
}

export type ListParams = {
  limit?: number;
  cursor?: string;
  sort?: string;
  created_after?: string;
  created_before?: string;
  updated_after?: string;
  updated_before?: string;
  filters: Record<string, string>;
};

/** The list's query string: the paging and sort parameters, and every other name as an equality filter of the object. */
export function listParams(object: ApiObject, query: URLSearchParams): { ok: true; value: ListParams } | { ok: false; error: ApiError } {
  const value: ListParams = { filters: {} };
  const seen = new Set<string>();
  for (const [name, raw] of query.entries()) {
    if (seen.has(name)) return { ok: false, error: apiError(400, "invalid_request", `The parameter ${name.slice(0, 40)} is given twice.`) };
    seen.add(name);
    if (raw.length > 500) return { ok: false, error: apiError(400, "invalid_request", "A parameter is too long.") };
    if (name === "limit") {
      if (!/^\d{1,3}$/.test(raw) || Number(raw) < 1 || Number(raw) > API_MAX_LIMIT) {
        return { ok: false, error: apiError(400, "invalid_limit", `limit is 1 to ${API_MAX_LIMIT}.`) };
      }
      value.limit = Number(raw);
    } else if (name === "sort") {
      if (!(API_SORTS as readonly string[]).includes(raw)) return { ok: false, error: apiError(400, "invalid_sort", `sort is one of ${API_SORTS.join(", ")}.`) };
      value.sort = raw;
    } else if (name === "cursor") {
      if (!/^[A-Za-z0-9_-]{1,400}$/.test(raw)) return { ok: false, error: apiError(400, "invalid_cursor", "The cursor is not valid.") };
      value.cursor = raw;
    } else if ((API_LIST_PARAMS as readonly string[]).includes(name)) {
      if (!TIMESTAMP.test(raw)) return { ok: false, error: apiError(400, "invalid_request", `${name} is an ISO 8601 date or time.`) };
      value[name as "created_after" | "created_before" | "updated_after" | "updated_before"] = raw;
    } else if (API_FILTER_FIELDS[object].includes(name)) {
      if ((name.endsWith("_id") || name === "created_by") && name !== "external_id" && name !== "tax_id" && !UUID.test(raw)) {
        return { ok: false, error: apiError(400, "invalid_filter", `${name} is an id.`) };
      }
      if (name === "is_active" && raw !== "true" && raw !== "false") {
        return { ok: false, error: apiError(400, "invalid_filter", "is_active is true or false.") };
      }
      value.filters[name] = raw;
    } else {
      return { ok: false, error: apiError(400, "invalid_filter", `Unknown parameter: ${name.slice(0, 40)}.`) };
    }
  }
  return { ok: true, value };
}

/**
 * L4: the body as text, refused at 413 without reading more than API_MAX_BODY_BYTES + 1 bytes: a Content-Length over
 * the cap is refused before anything is read, and a streamed body is cut as soon as it passes the cap.
 */
export async function readCappedBody(request: Request): Promise<{ ok: true; value: string } | { ok: false; error: ApiError }> {
  const tooLarge = { ok: false as const, error: apiError(413, "payload_too_large", `The body is larger than ${API_MAX_BODY_BYTES} bytes.`) };
  const declared = request.headers.get("content-length");
  if (declared !== null && (!/^\d{1,12}$/.test(declared) || Number(declared) > API_MAX_BODY_BYTES)) return tooLarge;
  if (!request.body) return { ok: true, value: "" };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > API_MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      return tooLarge;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.byteLength;
  }
  return { ok: true, value: new TextDecoder("utf-8").decode(all) };
}

/** A request body: a JSON object of at most API_MAX_BODY_BYTES. */
export function jsonBody(text: string): { ok: true; value: Record<string, unknown> } | { ok: false; error: ApiError } {
  if (new TextEncoder().encode(text).length > API_MAX_BODY_BYTES) {
    return { ok: false, error: apiError(413, "payload_too_large", `The body is larger than ${API_MAX_BODY_BYTES} bytes.`) };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: apiError(400, "invalid_json", "The body is not valid JSON.") };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: apiError(400, "invalid_body", "The body must be a JSON object.") };
  }
  return { ok: true, value: parsed as Record<string, unknown> };
}

/** The database's answer, checked: {status, body, headers} with headers of plain strings. */
export type ApiAnswer = { status: number; body: unknown; headers: Record<string, string>; logCode: string | null };

export function readAnswer(value: unknown): ApiAnswer | null {
  if (!value || typeof value !== "object") return null;
  const v = value as { status?: unknown; body?: unknown; headers?: unknown };
  if (typeof v.status !== "number" || !Number.isInteger(v.status) || v.status < 200 || v.status > 599) return null;
  const headers: Record<string, string> = {};
  if (v.headers && typeof v.headers === "object") {
    for (const [name, raw] of Object.entries(v.headers as Record<string, unknown>)) {
      if (/^[A-Za-z-]{1,40}$/.test(name) && typeof raw === "string" && /^[!-~ ]{0,100}$/.test(raw)) headers[name] = raw;
    }
  }
  const logCode = typeof (v as { log_code?: unknown }).log_code === "string" && /^[a-z0-9_]{1,40}$/i.test((v as { log_code: string }).log_code)
    ? (v as { log_code: string }).log_code
    : null;
  return { status: v.status, body: v.body ?? null, headers, logCode };
}

/** The error body every answer uses. */
export function errorBody(error: ApiError): { error: { code: string; message: string } } {
  return { error: { code: error.code, message: error.message } };
}

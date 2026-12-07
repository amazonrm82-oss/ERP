import "server-only";

import { createHash } from "node:crypto";

import { publicSenderAddress } from "@/lib/ip-prefix";
import { clientIp, keyedIpHash } from "@/lib/keyed-ip-hash";
import { serverLog } from "@/lib/log-server";
import { rateLimitedJson } from "@/lib/public-rate-limit";
import { createServiceClient } from "@/lib/supabase/service";

import { API_OBJECT_PATHS, type ApiObject } from "./fields";
import {
  apiError,
  bearerToken,
  errorBody,
  idempotencyKey,
  isRecordId,
  jsonBody,
  listParams,
  readAnswer,
  readCappedBody,
  UNAUTHORIZED,
  type ApiAnswer,
  type ApiError,
} from "./request";

// API-02 (leads, contacts), API-03, API-05 (owner (633) א, (634) א, (635) א; hard rule 5, "In use (API-02 …)"): the public
// REST API. The ONLY file of the API that holds the service key; it calls only public.api_rate_take (first, in its own
// short transaction: the key, the plan, the sender's 401 limit, the rate limits, last_used_at) and then one of the six
// action functions public.api_list / api_get / api_create / api_update / api_delete / api_upsert, always with the SHA-256
// of the presented key (the token never reaches the database or a log). The database does the work with the rights of
// the key's member. For servers: no CORS headers, no cookies.

export type ApiAction = "list" | "get" | "create" | "update" | "delete" | "upsert";

const BASE_HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

/** The database's "rate limited" answer (OPS-02: every such refusal goes through rateLimitedJson). */
function rateLimited(body: unknown): boolean {
  return !!body && typeof body === "object" && (body as { error?: { code?: unknown } }).error?.code === "rate_limited";
}

function reply(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  if (rateLimited(body)) {
    const retry = Number(headers["Retry-After"]);
    return rateLimitedJson(body as object, { retryAfterSeconds: Number.isFinite(retry) && retry > 0 ? retry : 60, headers: { ...headers, ...BASE_HEADERS } });
  }
  return Response.json(body, { status, headers: { ...headers, ...BASE_HEADERS } });
}

const fail = (error: ApiError, headers: Record<string, string> = {}) => reply(error.status, errorBody(error), headers);

/** The object of a URL segment, or null. */
export function apiObjectOf(path: string): ApiObject | null {
  return (API_OBJECT_PATHS as Record<string, ApiObject>)[path] ?? null;
}

type Rpc = { data: unknown; error: { code?: string } | null };

/** A statement timeout (57014; service_role's statement_timeout, owner (645) ב) answers like a lock timeout: 503 + Retry-After. */
const STATEMENT_TIMEOUT = "57014";
const TIMEOUT_ANSWER: ApiAnswer = {
  status: 503,
  body: errorBody(apiError(503, "timeout", "The request took too long. Try again.")),
  headers: { "Retry-After": "5" },
  logCode: "statement_timeout",
};

async function answerOf(result: Rpc, object: ApiObject, action: ApiAction | "rate"): Promise<ApiAnswer | null> {
  if (result.error?.code === STATEMENT_TIMEOUT) {
    await serverLog("warn", "api.timeout", { what: object, kind: action, code: STATEMENT_TIMEOUT });
    return TIMEOUT_ANSWER;
  }
  if (result.error) {
    await serverLog("error", "api.database_error", { what: object, kind: action, code: result.error.code ?? "unknown" });
    return null;
  }
  const answer = readAnswer(result.data);
  if (!answer) await serverLog("error", "api.answer_malformed", { what: object, kind: action });
  return answer;
}

/**
 * One request of the public API. `object` comes from the route's own folder; `id` from the URL (checked here).
 */
export async function handleApiRequest(request: Request, object: ApiObject, action: ApiAction, id?: string): Promise<Response> {
  const token = bearerToken(request.headers.get("authorization"));
  if (!token) return fail(UNAUTHORIZED, { "WWW-Authenticate": "Bearer" });
  if (id !== undefined && !isRecordId(id)) return fail(apiError(404, "not_found", "Not found."));

  const writes = action === "create" || action === "update" || action === "delete" || action === "upsert";
  const idem = idempotencyKey(writes ? request.headers.get("idempotency-key") : null);
  if (!idem.ok) return fail(idem.error);

  let body: Record<string, unknown> | null = null;
  if (action === "create" || action === "update" || action === "upsert") {
    const text = await readCappedBody(request);
    if (!text.ok) return fail(text.error);
    const parsed = jsonBody(text.value);
    if (!parsed.ok) return fail(parsed.error);
    body = parsed.value;
  }
  let params: Record<string, unknown> = {};
  if (action === "list") {
    const parsed = listParams(object, new URL(request.url).searchParams);
    if (!parsed.ok) return fail(parsed.error);
    params = parsed.value;
  }

  const supabase = createServiceClient();
  if (!supabase) return fail(apiError(503, "unavailable", "The API is not available right now."));
  const hash = createHash("sha256").update(token, "utf8").digest("hex");
  const key = idem.value;

  // the key, the plan and the limits first, in their own transaction (a refused or failed request still counts)
  const sender = keyedIpHash(publicSenderAddress(clientIp(request.headers)), "api");
  const taken = (await supabase.rpc("api_rate_take", { p_token_sha256: hash, p_ip_hash: sender })) as Rpc;
  const passed = !taken.error && !!taken.data && typeof taken.data === "object" && (taken.data as { ok?: unknown }).ok === true;
  const rate = passed
    ? readAnswer({ status: 200, body: null, headers: (taken.data as { headers?: unknown }).headers ?? {} })
    : await answerOf({ data: (taken.data as { answer?: unknown } | null)?.answer ?? null, error: taken.error }, object, "rate");
  if (!rate) return fail(apiError(500, "internal", "Something went wrong."));
  if (!passed) return reply(rate.status, rate.body, rate.headers);

  let result: Rpc;
  switch (action) {
    case "list":
      result = await supabase.rpc("api_list", { p_token_sha256: hash, p_object: object, p_params: params as never });
      break;
    case "get":
      result = await supabase.rpc("api_get", { p_token_sha256: hash, p_object: object, p_id: id as string });
      break;
    case "create":
      result = await supabase.rpc("api_create", { p_token_sha256: hash, p_object: object, p_body: body as never, p_idempotency_key: key });
      break;
    case "update":
      result = await supabase.rpc("api_update", { p_token_sha256: hash, p_object: object, p_id: id as string, p_body: body as never, p_idempotency_key: key });
      break;
    case "delete":
      result = await supabase.rpc("api_delete", { p_token_sha256: hash, p_object: object, p_id: id as string, p_idempotency_key: key });
      break;
    case "upsert":
      result = await supabase.rpc("api_upsert", { p_token_sha256: hash, p_object: object, p_body: body as never, p_idempotency_key: key });
      break;
  }

  const answer = await answerOf(result, object, action);
  if (!answer) return fail(apiError(500, "internal", "Something went wrong."), rate.headers);
  if (answer.status >= 500 && answer !== TIMEOUT_ANSWER) {
    await serverLog("error", "api.internal", { what: object, kind: action, status: String(answer.status), code: answer.logCode ?? "none" });
  }
  return reply(answer.status, answer.body, { ...rate.headers, ...answer.headers });
}

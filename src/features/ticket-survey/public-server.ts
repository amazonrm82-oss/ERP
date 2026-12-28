import "server-only";

import { errorCode } from "@/lib/db-read";
import { clientIp, keyedIpHash } from "@/lib/keyed-ip-hash";
import { serverLog } from "@/lib/log-server";
import { markNotFound } from "@/lib/public-not-found";
import { RATE_LIMITED_TEXT, rateLimitedJson } from "@/lib/public-rate-limit";
import { createServiceClient } from "@/lib/supabase/service";

import { CSAT_LINK_TOKEN, csatAnswerFrom, publicCsatFrom, type PublicCsat } from "./public";

// TKT-05 (owner's answer (1031) א; CLAUDE.md hard rule 5's approved pattern for public secret-link pages): the customer's
// page of a closed ticket's satisfaction survey reads only through public.ticket_survey_public() and sends only through
// public.ticket_survey_public_submit() (security definer, service_role only), which check the token, limit per link and per
// sender, and answer only the business's display fields; the submit writes one score 1..5 (and the optional comment, apart)
// once. No table is reached directly; no cookies, no visitor id. The sender's IP reaches the database only as the keyed hash
// of FXS-11 (scope "csat").

export type PublicCsatState = PublicCsat | "not-found" | "rate-limited" | "not-configured";

/** The survey behind a customer's link (a call: 120 per link and 60 per sender in 10 minutes, with the submit). */
export async function getPublicCsat(token: string, ip: string | null): Promise<PublicCsatState> {
  if (!CSAT_LINK_TOKEN.test(token)) return "not-found";
  const service = createServiceClient();
  if (!service) return "not-configured";
  const { data, error } = await service.rpc("ticket_survey_public", { p_token: token, p_ip_hash: keyedIpHash(ip, "csat") });
  if (error) {
    if (error.code === "P0002") return "not-found";
    throw new Error(`ticket_survey_public failed: ${errorCode(error)}`);
  }
  if (data && typeof data === "object" && !Array.isArray(data) && (data as { rate_limited?: unknown }).rate_limited === true) {
    return "rate-limited";
  }
  // OPS-02 review: a malformed answer is an error, never "not found" (which would count as a miss of the shared sender limit)
  const shaped = publicCsatFrom(data);
  if (!shaped) throw new Error("ticket_survey_public answered an unexpected shape");
  return shaped;
}

export type CsatReply = { ok: true; status: "saved" | "answered" } | { ok: false; reason: "not_found" | "not_configured" | "bad_request" | "too_large" | "invalid" | "rate_limited" | "error"; field?: "score" | "comment"; message?: string };

const MAX_BODY_BYTES = 8 * 1024;

const json = (status: number, reply: CsatReply) =>
  Response.json(reply, { status, headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });

/** POST /api/forms/csat/<token>: the answer, as JSON {score, comment?} (the page's own script posts it). */
export async function handleCsatSubmit(request: Request, token: string): Promise<Response> {
  if (!CSAT_LINK_TOKEN.test(token)) return markNotFound(json(404, { ok: false, reason: "not_found" }));
  const service = createServiceClient();
  if (!service) return json(503, { ok: false, reason: "not_configured" });
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return json(413, { ok: false, reason: "too_large" });
  let answer: { score: number; comment: string | null } | null;
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return json(413, { ok: false, reason: "too_large" });
    answer = csatAnswerFrom(JSON.parse(raw));
  } catch {
    answer = null;
  }
  if (!answer) return json(400, { ok: false, reason: "bad_request" });

  const { data, error } = await service.rpc("ticket_survey_public_submit", {
    p_token: token,
    p_ip_hash: keyedIpHash(clientIp(request.headers), "csat"),
    p_score: answer.score,
    p_comment: answer.comment,
  });
  if (error) {
    if (error.code === "P0002") return markNotFound(json(404, { ok: false, reason: "not_found" }));
    await serverLog("error", "csat.submit_failed", { code: error.code });
    return json(500, { ok: false, reason: "error" });
  }
  const reply = (data && typeof data === "object" && !Array.isArray(data) ? data : {}) as { status?: unknown; rate_limited?: unknown; field?: unknown };
  if (reply.rate_limited === true) return rateLimitedJson({ ok: false, reason: "rate_limited", message: RATE_LIMITED_TEXT });
  if (reply.status === "saved" || reply.status === "answered") return json(200, { ok: true, status: reply.status });
  if (reply.status === "invalid") return json(400, { ok: false, reason: "invalid", field: reply.field === "comment" ? "comment" : "score" });
  await serverLog("error", "csat.submit_shape", {});
  return json(500, { ok: false, reason: "error" });
}

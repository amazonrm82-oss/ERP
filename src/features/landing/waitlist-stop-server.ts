import "server-only";

import { errorCode } from "@/lib/db-read";
import { clientIp, keyedIpHash } from "@/lib/keyed-ip-hash";
import { serverLog } from "@/lib/log-server";
import { markNotFound } from "@/lib/public-not-found";
import { RATE_LIMITED_TEXT, rateLimitedJson, rateLimitedText } from "@/lib/public-rate-limit";
import { createServiceClient } from "@/lib/supabase/service";

import { WAITLIST_STOP_TEXTS, WAITLIST_STOP_TOKEN } from "./waitlist-email";

// LND-13's sender (owner (491) א; the approved pattern for public secret-link pages, CLAUDE.md hard rule 5): the unsubscribe
// link of the landing waitlist's one email reads and writes only through public.landing_waitlist_stop() (security definer,
// service_role only), which checks the token, limits per sender and per link, and does only this: takes the address off the
// list, once. No table is reached directly; no cookies, no visitor id. The sender's IP reaches the database only as the keyed
// hash of FXS-11 (scope "waitlist"). The answer names only the plan's public name, never the address.

export type WaitlistStopStatus = "listed" | "removed";

export type WaitlistStopPage = { status: WaitlistStopStatus; plan: string } | "not-found" | "rate-limited" | "not-configured";

type Answer = { kind: "ok"; status: WaitlistStopStatus; plan: string } | { kind: "not-found" } | { kind: "rate-limited" } | { kind: "not-configured" };

async function call(token: string, ip: string | null, stop: boolean): Promise<Answer> {
  if (!WAITLIST_STOP_TOKEN.test(token)) return { kind: "not-found" };
  const service = createServiceClient();
  if (!service) return { kind: "not-configured" };
  const { data, error } = await service.rpc("landing_waitlist_stop", { p_token: token, p_ip_hash: keyedIpHash(ip, "waitlist") ?? undefined, p_stop: stop });
  if (error) throw new Error(`landing_waitlist_stop failed: ${errorCode(error)}`);
  const r = (data && typeof data === "object" && !Array.isArray(data) ? data : {}) as Record<string, unknown>;
  if (r.rate_limited === true) return { kind: "rate-limited" };
  if (r.status === "not_found") return { kind: "not-found" };
  if ((r.status === "listed" || r.status === "removed") && typeof r.plan === "string") return { kind: "ok", status: r.status, plan: r.plan };
  // OPS-02 review: a malformed answer is an error, never "not found"
  throw new Error("landing_waitlist_stop answered an unexpected shape");
}

/** The page: reads only (a link scanner that opens the link removes nothing). */
export async function getWaitlistStopPage(token: string, ip: string | null): Promise<WaitlistStopPage> {
  const answer = await call(token, ip, false);
  if (answer.kind === "ok") return { status: answer.status, plan: answer.plan };
  return answer.kind;
}

const json = (status: number, body: Record<string, unknown>) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
const text = (status: number, message: string) =>
  new Response(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });

/**
 * POST /api/forms/waitlist-stop/<token>: the page's button (JSON) or a mail program's one-click unsubscribe (RFC 8058,
 * application/x-www-form-urlencoded with List-Unsubscribe=One-Click). The body is read only to tell the two apart.
 */
export async function handleWaitlistStop(request: Request, token: string): Promise<Response> {
  const oneClick = (request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/x-www-form-urlencoded");
  const notFound = () => markNotFound(oneClick ? text(404, WAITLIST_STOP_TEXTS.notFound) : json(404, { ok: false, message: WAITLIST_STOP_TEXTS.notFound }));
  if (!WAITLIST_STOP_TOKEN.test(token)) return notFound();
  if (Number(request.headers.get("content-length") ?? 0) > 2048) return oneClick ? text(413, WAITLIST_STOP_TEXTS.error) : json(413, { ok: false, message: WAITLIST_STOP_TEXTS.error });
  let raw = "";
  try {
    raw = (await request.text()).slice(0, 2048);
  } catch {
    raw = "";
  }
  if (oneClick && !new URLSearchParams(raw).has("List-Unsubscribe")) return text(400, WAITLIST_STOP_TEXTS.error);
  let answer: Answer;
  try {
    answer = await call(token, clientIp(request.headers), true);
  } catch {
    await serverLog("error", "waitlist.stop_failed", {});
    return oneClick ? text(500, WAITLIST_STOP_TEXTS.error) : json(500, { ok: false, message: WAITLIST_STOP_TEXTS.error });
  }
  // RVW-143: the hourly cleanup removes a row soon after its one email went out, so a mail program's one-click post of a
  // well-formed token that is not found answers like a removal (200, nothing to remove; the same answer for every such
  // token, so nothing about the list leaks) and is not a miss of OPS-02's shared limit. The database's own per-sender
  // limit (60 calls in 10 minutes, counted before the lookup) still bounds it while the keyed IP hash secret is set; without
  // the secret neither that limit nor OPS-02 counts anything, as before this change. The page's button keeps the 404.
  if (answer.kind === "not-found") return oneClick ? text(200, WAITLIST_STOP_TEXTS.removed) : notFound();
  if (answer.kind === "rate-limited") return oneClick ? rateLimitedText(RATE_LIMITED_TEXT) : rateLimitedJson({ ok: false, message: RATE_LIMITED_TEXT });
  if (answer.kind === "not-configured") return oneClick ? text(503, WAITLIST_STOP_TEXTS.notConfigured) : json(503, { ok: false, message: WAITLIST_STOP_TEXTS.notConfigured });
  return oneClick ? text(200, WAITLIST_STOP_TEXTS.removed) : json(200, { ok: true });
}

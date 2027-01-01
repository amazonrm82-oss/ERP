import "server-only";

import { readLimitedBody } from "@/features/ad-leads/read-body";
import { notAVisit } from "@/features/landing/measure";
import { errorCode } from "@/lib/db-read";
import { clientIp, keyedIpHash } from "@/lib/keyed-ip-hash";
import { markNotFound } from "@/lib/public-not-found";
import { serverLog } from "@/lib/log-server";
import { RATE_LIMITED_PAGE_TEXT, RATE_LIMITED_TEXT, rateLimitedJson, rateLimitedText } from "@/lib/public-rate-limit";
import { createServiceClient } from "@/lib/supabase/service";

import { PORTAL_ITEM_PATH, PORTAL_ITEM_REF, PORTAL_LINK_TOKEN, portalTicketFrom, publicPortalFrom, publicPortalPath, type PublicPortal } from "./public";

// PTL-02..PTL-04 (owner (904) ב, 26 December 2026; CLAUDE.md hard rule 5's approved pattern for public secret-link pages): the
// customer's portal reads only through public.portal_public() and opens an item only through public.portal_open() (both
// security definer, service_role only), which check the token and answer only what the page needs. No table is reached
// directly; no cookies, no visitor id. The sender's IP reaches the database only as the keyed hash of FXS-11 (scope "portal").

export type PublicPortalState = PublicPortal | "not-found" | "rate-limited" | "not-configured";

export const PORTAL_MESSAGES = {
  "not-found": "הקישור אינו זמין. ייתכן שהוא בוטל או שהוחלף בקישור חדש. לקבלת קישור פנו לעסק ששלח אותו.",
  "rate-limited": RATE_LIMITED_PAGE_TEXT,
  "not-configured": "האזור האישי אינו זמין כרגע.",
} as const;

const isRateLimited = (data: unknown) =>
  Boolean(data) && typeof data === "object" && !Array.isArray(data) && (data as { rate_limited?: unknown }).rate_limited === true;

/** The portal behind a customer's link (a view: 120 per link and 60 per sender in 10 minutes, opens included). */
export async function getPublicPortal(token: string, ip: string | null): Promise<PublicPortalState> {
  if (!PORTAL_LINK_TOKEN.test(token)) return "not-found";
  const service = createServiceClient();
  if (!service) return "not-configured";
  const { data, error } = await service.rpc("portal_public", { p_token: token, p_ip_hash: keyedIpHash(ip, "portal") });
  if (error) {
    if (error.code === "P0002") return "not-found";
    throw new Error(`portal_public failed: ${errorCode(error)}`);
  }
  if (isRateLimited(data)) return "rate-limited";
  // OPS-02 review: a malformed answer is an error, never "not found" (which would count as a miss of the shared sender limit)
  const shaped = publicPortalFrom(data);
  if (!shaped) throw new Error("portal_public answered an unexpected shape");
  return shaped;
}

const text = (status: number, body: string) =>
  new Response(body, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex" },
  });

const redirect = (location: string) =>
  new Response(null, { status: 303, headers: { Location: location, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });

/**
 * GET /f/portal/<token>/go/<ref>: opens one quote, document or (owner (955) ב) order of the portal. public.portal_open answers the
 * item page's path with a link derived from the portal's token (or {gone}); the visitor is sent there (303). A preview bot or a
 * prefetch reads nothing, so no link is made for it.
 */
export async function handlePortalOpen(request: Request, token: string, ref: string): Promise<Response> {
  if (notAVisit(request.headers)) return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  if (!PORTAL_LINK_TOKEN.test(token)) return markNotFound(text(404, PORTAL_MESSAGES["not-found"]));
  const back = publicPortalPath(token);
  if (!PORTAL_ITEM_REF.test(ref)) return redirect(`${back}?gone=1`);
  const service = createServiceClient();
  if (!service) return text(503, PORTAL_MESSAGES["not-configured"]);
  const { data, error } = await service.rpc("portal_open", { p_token: token, p_ref: ref, p_ip_hash: keyedIpHash(clientIp(request.headers), "portal") });
  if (error) {
    if (error.code === "P0002") return markNotFound(text(404, PORTAL_MESSAGES["not-found"]));
    throw new Error(`portal_open failed: ${errorCode(error)}`);
  }
  if (isRateLimited(data)) return rateLimitedText(RATE_LIMITED_PAGE_TEXT, { headers: { "Referrer-Policy": "no-referrer", "Cache-Control": "no-store" } });
  const answer = (data && typeof data === "object" && !Array.isArray(data) ? data : {}) as { path?: unknown; gone?: unknown };
  if (typeof answer.path === "string" && PORTAL_ITEM_PATH.test(answer.path)) return redirect(answer.path);
  if (answer.gone === true) return redirect(`${back}?gone=1`);
  throw new Error("portal_open answered an unexpected shape");
}

export type PortalTicketReply =
  | { ok: true }
  | { ok: false; reason: "not_found" | "not_configured" | "bad_request" | "too_large" | "invalid" | "unavailable" | "rate_limited" | "error"; field?: "subject" | "body"; message?: string };

const MAX_TICKET_BYTES = 16 * 1024;

/** The ticket form's 429 body, the same from the handler and from OPS-02's shared guard in the route (RVW-276 (b)). */
export const PORTAL_TICKET_RATE_LIMITED: PortalTicketReply = { ok: false, reason: "rate_limited", message: RATE_LIMITED_TEXT };

const json = (status: number, reply: PortalTicketReply) =>
  Response.json(reply, { status, headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });

/**
 * POST /api/forms/portal/<token>/ticket (TKT-02 portal tickets, owner 31 December 2026): the customer opens a support ticket
 * from the portal, JSON {subject, body, website_url?} (the honeypot), posted by the portal page's own script. Only
 * public.portal_ticket_submit is called (service_role only): the portal's own not-found rule and counters, the tickets key,
 * 5 tickets per portal in 10 minutes and 20 a day, the ticket opened on the portal's customer only. No cookies, no visitor id.
 */
export async function handlePortalTicketSubmit(request: Request, token: string): Promise<Response> {
  if (!PORTAL_LINK_TOKEN.test(token)) return markNotFound(json(404, { ok: false, reason: "not_found" }));
  const service = createServiceClient();
  if (!service) return json(503, { ok: false, reason: "not_configured" });
  // RVW-276 (c): read as a stream and stop at 16 KB of bytes, also without a content-length header
  const bytes = await readLimitedBody(request, MAX_TICKET_BYTES).catch(() => undefined);
  if (bytes === null) return json(413, { ok: false, reason: "too_large" });
  let ticket: ReturnType<typeof portalTicketFrom>;
  try {
    if (!bytes) throw new Error("unreadable");
    ticket = portalTicketFrom(JSON.parse(new TextDecoder().decode(bytes)));
  } catch {
    ticket = null;
  }
  if (!ticket) return json(400, { ok: false, reason: "bad_request" });

  const { data, error } = await service.rpc("portal_ticket_submit", {
    p_token: token,
    p_ip_hash: keyedIpHash(clientIp(request.headers), "portal"),
    p_subject: ticket.subject,
    p_body: ticket.body,
    p_honeypot: ticket.honeypot,
  });
  if (error) {
    if (error.code === "P0002") return markNotFound(json(404, { ok: false, reason: "not_found" }));
    await serverLog("error", "portal.ticket_failed", { code: error.code });
    return json(500, { ok: false, reason: "error" });
  }
  const reply = (data && typeof data === "object" && !Array.isArray(data) ? data : {}) as { status?: unknown; rate_limited?: unknown; field?: unknown };
  if (reply.rate_limited === true) return rateLimitedJson(PORTAL_TICKET_RATE_LIMITED, { headers: { "Referrer-Policy": "no-referrer" } });
  if (reply.status === "received") return json(200, { ok: true });
  if (reply.status === "unavailable") return json(409, { ok: false, reason: "unavailable" });
  if (reply.status === "invalid") return json(400, { ok: false, reason: "invalid", field: reply.field === "body" ? "body" : "subject" });
  await serverLog("error", "portal.ticket_shape", {});
  return json(500, { ok: false, reason: "error" });
}

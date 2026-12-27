import "server-only";

import { notAVisit } from "@/features/landing/measure";
import { errorCode } from "@/lib/db-read";
import { clientIp, keyedIpHash } from "@/lib/keyed-ip-hash";
import { markNotFound } from "@/lib/public-not-found";
import { RATE_LIMITED_PAGE_TEXT, rateLimitedText } from "@/lib/public-rate-limit";
import { createServiceClient } from "@/lib/supabase/service";

import { PORTAL_ITEM_PATH, PORTAL_ITEM_REF, PORTAL_LINK_TOKEN, publicPortalFrom, publicPortalPath, type PublicPortal } from "./public";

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

import "server-only";

import { clientIp, keyedIpHash } from "@/lib/keyed-ip-hash";
import { serverLog } from "@/lib/log-server";
import { markNotFound } from "@/lib/public-not-found";
import { rateLimitedText } from "@/lib/public-rate-limit";
import { createServiceClient } from "@/lib/supabase/service";

// EML-06, owner's answer (782) א (16 December 2026): open and click counts of the emails a business sends its customers, off
// by default, counts only, no IP. Hard rule 5's secret-link pattern: each route calls only public.email_track (service_role
// only), which looks the 64-hex token up by its SHA-256, limits it (60 a token and 300 a sender in 10 minutes; the sender is
// the keyed IP hash of scope `email-track`, kept as a bucket number only) and counts the open or the click per message
// while the business keeps the switch on. Nothing of the visitor is kept: no IP, user agent, visitor id or cookie. A click
// goes only to the target stored when the email was composed, never to an address from the request.

const TOKEN = /^[0-9a-f]{64}$/;

// a transparent 1x1 GIF (43 bytes)
const PIXEL = Uint8Array.from(Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64"));

const NO_TRACE = { "Cache-Control": "no-store, max-age=0", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex" };

function pixel(): Response {
  return new Response(PIXEL, { status: 200, headers: { "Content-Type": "image/gif", "Content-Length": String(PIXEL.byteLength), ...NO_TRACE } });
}

function text(status: number, message: string): Response {
  return new Response(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8", ...NO_TRACE } });
}

type Answer = { status: "ok"; url?: string } | { status: "not_found" } | { rate_limited: true };

function answerOf(data: unknown): Answer | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const r = data as Record<string, unknown>;
  if (r.rate_limited === true) return { rate_limited: true };
  if (r.status === "not_found") return { status: "not_found" };
  if (r.status === "ok") {
    if (r.url === undefined) return { status: "ok" };
    // only the stored target: an https address without spaces or quotes (the database judged it with app.qr_target_url_ok)
    return typeof r.url === "string" && r.url.length <= 2048 && /^https:\/\/[^\s<>"']+$/.test(r.url) ? { status: "ok", url: r.url } : null;
  }
  return null;
}

async function track(request: Request, token: string, kind: "open" | "click"): Promise<Answer | "unavailable"> {
  const service = createServiceClient();
  if (!service) return "unavailable";
  const { data, error } = await service.rpc("email_track", { p_token: token, p_kind: kind, p_ip_hash: keyedIpHash(clientIp(request.headers), "email-track") ?? undefined });
  if (error) {
    await serverLog("error", "email_track.failed", { code: error.code, error: error.message });
    return "unavailable";
  }
  return answerOf(data) ?? "unavailable";
}

/**
 * GET /api/email/o/<token>: the open pixel. Always the same transparent GIF (a wrong, unknown or limited token, or a failure,
 * included), so a mail program never shows a broken image and nothing tells a visitor whether a token exists.
 */
export async function handleEmailOpen(request: Request, token: string): Promise<Response> {
  if (TOKEN.test(token)) await track(request, token, "open");
  return pixel();
}

/** GET /api/email/c/<token>: counts the click and redirects to the stored target only. */
export async function handleEmailClick(request: Request, token: string): Promise<Response> {
  if (!TOKEN.test(token)) return markNotFound(text(404, "הקישור לא נמצא."));
  const answer = await track(request, token, "click");
  if (answer === "unavailable") return text(503, "הקישור לא זמין כרגע. נסו שוב בעוד רגע.");
  if ("rate_limited" in answer) return rateLimitedText(undefined, { headers: NO_TRACE });
  if (answer.status === "not_found" || !answer.url) return markNotFound(text(404, "הקישור לא נמצא."));
  return new Response(null, { status: 302, headers: { Location: answer.url, ...NO_TRACE } });
}

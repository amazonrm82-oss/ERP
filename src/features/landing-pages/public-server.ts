import "server-only";

import { parseAttribution } from "@/features/intake/attribution";
import { HONEYPOT_FIELD, STARTED_AT_FIELD } from "@/features/intake/fields";
import type { Json } from "@/lib/database.types";
import { errorCode } from "@/lib/db-read";
import { clientIp, keyedIpHash as keyedHash } from "@/lib/keyed-ip-hash";
import { serverLog } from "@/lib/log-server";
import { RATE_LIMITED_TEXT, rateLimitedJson } from "@/lib/public-rate-limit";
import { createServiceClient } from "@/lib/supabase/service";
import { floodCaptchaCheck, floodCaptchaSiteKey, type FloodCaptcha } from "@/features/intake/flood-captcha-server";

import { publicLandingPageFrom, type PublicLandingPage } from "./public";

// CMP-06 (owner (1139) ב): a landing page on our own domain, in the approved pattern for secret-link pages (hard rule 5,
// under BIZ-01's conditions): the server reads only through public.landing_page_public() and sends the lead form only
// through public.landing_page_submit() (security definer, service_role only), which check the token and answer only public
// fields; the form goes on to the existing intake_submit. No table is reached directly; no cookies, no visitor id.

const TOKEN = /^[0-9a-f]{32}$/;

// FXS-11: the sender's IP as a keyed hash (src/lib/keyed-ip-hash.ts); the database scopes it further per page
const keyedIpHash = (ip: string | null) => keyedHash(ip, "lpage");
// a human needs more than this to fill in the details
const MIN_FILL_MS = 2000;
const MAX_BODY_BYTES = 8 * 1024;

export type PublicLandingPageState = PublicLandingPage | "not-found" | "rate-limited" | "not-configured";

/** The page behind a token (a view: 60 per sender in 10 minutes). */
export async function getPublicLandingPage(token: string, ip: string | null): Promise<PublicLandingPageState> {
  if (!TOKEN.test(token)) return "not-found";
  const service = createServiceClient();
  if (!service) return "not-configured";
  const { data, error } = await service.rpc("landing_page_public", { p_token: token, p_ip_hash: keyedIpHash(ip) });
  if (error) {
    if (error.code === "P0002") return "not-found";
    throw new Error(`landing_page_public failed: ${errorCode(error)}`);
  }
  if (data && typeof data === "object" && !Array.isArray(data) && (data as { rate_limited?: unknown }).rate_limited === true) {
    return "rate-limited";
  }
  return publicLandingPageFrom(data) ?? "not-found";
}

/**
 * CAP-12 (owner (1155) א): the Turnstile site key while the page's form is flooded (public.public_form_captcha_needed, service_role
 * only, a boolean), else null: the page then draws the widget. Not a view: nothing is counted.
 */
export async function landingPageFloodCaptcha(token: string, ip: string | null): Promise<FloodCaptcha | null> {
  if (!TOKEN.test(token)) return null;
  const service = createServiceClient();
  if (!service) return null;
  return floodCaptchaSiteKey("landing", token, () => service.rpc("public_form_captcha_needed", { p_kind: "landing", p_token: token, p_ip_hash: keyedIpHash(ip) }));
}

const MESSAGES = {
  notFound: "הדף לא נמצא או שאינו פעיל.",
  notConfigured: "הדף אינו זמין כרגע.",
  badRequest: "לא הצלחנו לקרוא את הפרטים שנשלחו.",
  tooLarge: "הפרטים שנשלחו ארוכים מדי.",
  missing: "יש לכתוב שם ומספר טלפון או אימייל.",
  email: "כתובת האימייל אינה תקינה.",
  rateLimited: RATE_LIMITED_TEXT,
  error: "משהו השתבש. נסו שוב בעוד רגע.",
} as const;

// captcha: CAP-12, the Turnstile site key while the form is flooded and this send carried no valid token
export type LandingPageReply = { ok: true } | { ok: false; message: string; captcha?: FloodCaptcha };

// (1158) ב: never framed, no-referrer (next.config.ts sets the same for the page)
const json = (status: number, reply: LandingPageReply) =>
  Response.json(reply, { status, headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });

function text(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim().slice(0, max) : null;
}

/** POST /api/forms/lp/<token>: the lead form, as JSON (the page's own script posts it). */
export async function handleLandingPageSubmit(request: Request, token: string): Promise<Response> {
  if (!TOKEN.test(token)) return json(404, { ok: false, message: MESSAGES.notFound });
  const service = createServiceClient();
  if (!service) return json(503, { ok: false, message: MESSAGES.notConfigured });
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return json(413, { ok: false, message: MESSAGES.tooLarge });
  let body: Record<string, unknown>;
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return json(413, { ok: false, message: MESSAGES.tooLarge });
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return json(400, { ok: false, message: MESSAGES.badRequest });
    body = parsed as Record<string, unknown>;
  } catch {
    return json(400, { ok: false, message: MESSAGES.badRequest });
  }

  const startedAt = Number(body[STARTED_AT_FIELD]);
  const isSpam = text(body[HONEYPOT_FIELD], 200) !== null || (Number.isFinite(startedAt) && startedAt > 0 && Date.now() - startedAt < MIN_FILL_MS);
  // only what the page's form asks; anything else is dropped here and again in the database
  const payload = {
    full_name: text(body.full_name, 200),
    phone: text(body.phone, 40),
    email: text(body.email, 254),
    message: text(body.message, 2000),
    attribution: parseAttribution(body),
  };
  if (!payload.full_name || (!payload.phone && !payload.email)) return json(400, { ok: false, message: MESSAGES.missing });

  // CAP-12: only while the form is flooded, the send needs a valid Turnstile token. A refused send is still handed to the
  // submit as spam with nothing in it (counted against the sender, nothing kept), so the flood holds while refused sends keep coming
  const ipHash = keyedIpHash(clientIp(request.headers));
  const flood = await floodCaptchaCheck(
    "landing",
    token,
    () => service.rpc("public_form_captcha_needed", { p_kind: "landing", p_token: token, p_ip_hash: ipHash }),
    body,
    clientIp(request.headers),
  );

  const { error } = await service.rpc("landing_page_submit", {
    p_token: token,
    p_payload: (flood.ok ? payload : {}) as unknown as Json,
    p_ip_hash: ipHash,
    p_user_agent: flood.ok ? (request.headers.get("user-agent")?.slice(0, 300) ?? null) : null,
    p_is_spam: !flood.ok || isSpam,
  });
  // the submit's own "not found", "closed" and rate-limit answers win over the CAPTCHA refusal
  const captchaRefusal = () => json(403, { ok: false, message: (flood as { message: string }).message, captcha: (flood as { captcha: FloodCaptcha }).captcha });
  if (error) {
    if (error.code === "P0002") return json(404, { ok: false, message: MESSAGES.notFound });
    if (error.hint === "rate_limited") return rateLimitedJson({ ok: false, message: MESSAGES.rateLimited });
    if (error.code === "22023") return json(400, { ok: false, message: /email/i.test(error.message) ? MESSAGES.email : MESSAGES.missing });
    // intake_submit's own refusal of the business (it stopped taking leads between the page's check and the submit): the
    // same neutral answer as a page that is not available, never a 500
    if (error.code === "P0001") return json(503, { ok: false, message: MESSAGES.notConfigured });
    if (!flood.ok) return captchaRefusal();
    await serverLog("error", "landing_page.submit_failed", { code: error.code, error: error.message });
    return json(500, { ok: false, message: MESSAGES.error });
  }
  if (!flood.ok) return captchaRefusal();
  // spam is answered like the rest
  return json(200, { ok: true });
}

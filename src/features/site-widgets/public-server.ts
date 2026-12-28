import "server-only";

import { brandPalette, DEFAULT_PICKER_COLOR } from "@/features/branding/color";
import { parseAttribution } from "@/features/intake/attribution";
import { HONEYPOT_FIELD, STARTED_AT_FIELD } from "@/features/intake/fields";
import type { Json } from "@/lib/database.types";
import { clientIp, keyedIpHash as keyedHash } from "@/lib/keyed-ip-hash";
import { RATE_LIMITED_TEXT, rateLimitedJson } from "@/lib/public-rate-limit";
import { createServiceClient } from "@/lib/supabase/service";
import { floodCaptchaCheck, floodCaptchaSiteKey, type FloodCaptcha } from "@/features/intake/flood-captcha-server";

import { isWidgetToken, widgetFormPath } from "./paths";
import { publicWidgetFrom, type PublicWidget } from "./public";
import { widgetScript } from "./script";
import { serverLog } from "@/lib/log-server";
import { errorCode } from "@/lib/db-read";

// SPD-07: the site widget, in the approved pattern for public secret-link pages (owner, 13 October 2026; hard rule 5):
// the server reads only through public.site_widget_public() and sends the form only through public.site_widget_submit()
// (security definer, service_role only), which check the token and answer only the display settings; the form goes on
// to the existing intake_submit. No table is reached directly; no cookies, no visitor id.

// a human needs more than this to fill in the details
const MIN_FILL_MS = 2000;
const MAX_BODY_BYTES = 8 * 1024;
// the script is the same for every visitor: browsers and the CDN keep it a few minutes, so a busy site does not reach
// the database on every page view, and a widget switched off stops within that time
const SCRIPT_CACHE = "public, max-age=300, s-maxage=300";

export type PublicWidgetState = PublicWidget | "not-found" | "rate-limited" | "not-configured";

// FXS-11: the sender's IP as a keyed hash (src/lib/keyed-ip-hash.ts, scope "widget", the value this page always used);
// the database scopes it further per widget (app.site_widget_sender), so one visitor is a different sender on every widget
const keyedIpHash = (ip: string | null) => keyedHash(ip, "widget");

/** The widget behind a token; with an address the view counts (60 per sender in 10 minutes). */
export async function getPublicWidget(token: string, ip: string | null): Promise<PublicWidgetState> {
  if (!isWidgetToken(token)) return "not-found";
  const service = createServiceClient();
  if (!service) return "not-configured";
  const { data, error } = await service.rpc("site_widget_public", { p_token: token, p_ip_hash: keyedIpHash(ip) });
  if (error) {
    if (error.code === "P0002") return "not-found";
    throw new Error(`site_widget_public failed: ${errorCode(error)}`);
  }
  if (data && typeof data === "object" && !Array.isArray(data) && (data as { rate_limited?: unknown }).rate_limited === true) {
    return "rate-limited";
  }
  return publicWidgetFrom(data) ?? "not-found";
}

const js = (status: number, body: string, cache: string) =>
  new Response(body, {
    status,
    headers: { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": cache, "X-Content-Type-Options": "nosniff" },
  });

/** GET /f/w/<token>.js: the widget's script, with its display settings in it. Not counted per visitor (cached). */
export async function handleWidgetScript(token: string): Promise<Response> {
  const widget = await getPublicWidget(token, null);
  if (widget === "not-configured") return js(503, "/* widget unavailable */\n", "no-store");
  if (typeof widget === "string") return js(404, "/* widget not found */\n", "public, max-age=60, s-maxage=60");
  const palette = brandPalette(widget.brand.color ?? DEFAULT_PICKER_COLOR);
  const body = widgetScript({
    label: widget.label,
    position: widget.position,
    whatsapp: widget.whatsapp,
    call: widget.call,
    formPath: widget.form ? widgetFormPath(token) : null,
    chat: widget.chat,
    accent: palette.accent,
    onAccent: palette.onAccent,
  });
  return js(200, body, SCRIPT_CACHE);
}

/**
 * CAP-12 (owner (509) א): the Turnstile site key while the widget's form is flooded (public.public_form_captcha_needed, service_role
 * only, a boolean), else null: the page then draws the widget. Not a view: nothing is counted.
 */
export async function widgetFloodCaptcha(token: string, ip: string | null): Promise<FloodCaptcha | null> {
  if (!isWidgetToken(token)) return null;
  const service = createServiceClient();
  if (!service) return null;
  return floodCaptchaSiteKey("widget", token, () => service.rpc("public_form_captcha_needed", { p_kind: "widget", p_token: token, p_ip_hash: keyedIpHash(ip) }));
}

const MESSAGES = {
  notFound: "הטופס לא נמצא או שאינו פעיל.",
  notConfigured: "הטופס אינו זמין כרגע.",
  badRequest: "לא הצלחנו לקרוא את הפרטים שנשלחו.",
  tooLarge: "הפרטים שנשלחו ארוכים מדי.",
  missing: "יש לכתוב שם ומספר טלפון או אימייל.",
  contactMissing: "יש לכתוב מספר טלפון או אימייל.",
  // ECM-03: the chat box needs the message and a way back to the visitor
  chatMissing: "יש לכתוב הודעה ומספר טלפון או אימייל, כדי שנוכל לחזור אליכם.",
  email: "כתובת האימייל אינה תקינה.",
  rateLimited: RATE_LIMITED_TEXT,
  error: "משהו השתבש. נסו שוב בעוד רגע.",
} as const;

// captcha: CAP-12, the Turnstile site key while the form is flooded and this send carried no valid token
export type WidgetReply = { ok: true } | { ok: false; message: string; captcha?: FloodCaptcha };

const json = (status: number, reply: WidgetReply) => Response.json(reply, { status, headers: { "Cache-Control": "no-store" } });

function text(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim().slice(0, max) : null;
}

/** POST /api/forms/widget/<token>: the widget's short form, as JSON (the form page's own script posts it). */
export async function handleWidgetSubmit(request: Request, token: string): Promise<Response> {
  if (!isWidgetToken(token)) return json(404, { ok: false, message: MESSAGES.notFound });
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
  // only what the widget's form asks, plus the page and campaign keys; anything else is dropped here and in the database
  const payload = {
    full_name: text(body.full_name, 200),
    phone: text(body.phone, 40),
    email: text(body.email, 254),
    message: text(body.message, 2000),
    attribution: parseAttribution(body),
  };
  // a way back to the visitor in both modes; ECM-03: the name (short form) or the message and a valid phone or email (chat
  // box) are judged by the database from the widget's stored mode, never from anything the visitor sends
  if (!payload.phone && !payload.email) return json(400, { ok: false, message: MESSAGES.contactMissing });

  // CAP-12: only while the form is flooded, the send needs a valid Turnstile token. A refused send is still handed to the
  // submit as spam with nothing in it (counted against the sender, nothing kept), so the flood holds while refused sends keep coming
  const ipHash = keyedIpHash(clientIp(request.headers));
  const flood = await floodCaptchaCheck(
    "widget",
    token,
    () => service.rpc("public_form_captcha_needed", { p_kind: "widget", p_token: token, p_ip_hash: ipHash }),
    body,
    clientIp(request.headers),
  );

  const { error } = await service.rpc("site_widget_submit", {
    p_token: token,
    p_payload: (flood.ok ? payload : {}) as unknown as Json,
    p_ip_hash: ipHash,
    p_user_agent: flood.ok ? (request.headers.get("user-agent")?.slice(0, 300) ?? null) : null,
    p_is_spam: !flood.ok || isSpam,
  });
  // CAP-12 (review): the submit's own "not found", "closed" and rate-limit answers win over the CAPTCHA refusal
  const captchaRefusal = () => json(403, { ok: false, message: (flood as { message: string }).message, captcha: (flood as { captcha: FloodCaptcha }).captcha });
  if (error) {
    if (error.code === "P0002") return json(404, { ok: false, message: MESSAGES.notFound });
    if (error.hint === "rate_limited") return rateLimitedJson({ ok: false, message: MESSAGES.rateLimited });
    if (error.code === "22023" && error.hint === "site_chat:incomplete") return json(400, { ok: false, message: MESSAGES.chatMissing });
    if (error.code === "22023" && error.hint === "site_widget:name") return json(400, { ok: false, message: MESSAGES.missing });
    if (error.code === "22023") return json(400, { ok: false, message: /email/i.test(error.message) ? MESSAGES.email : MESSAGES.missing });
    if (!flood.ok) return error.code === "P0001" ? json(503, { ok: false, message: MESSAGES.notConfigured }) : captchaRefusal();
    await serverLog("error", "site_widget.submit_failed", { code: error.code, error: error.message });
    return json(500, { ok: false, message: MESSAGES.error });
  }
  if (!flood.ok) return captchaRefusal();
  // spam is answered like the rest
  return json(200, { ok: true });
}

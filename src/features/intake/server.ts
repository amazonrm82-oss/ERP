import "server-only";

import type { Json } from "@/lib/database.types";
import { clientIp, keyedIpHash } from "@/lib/keyed-ip-hash";
import { RATE_LIMITED_TEXT, rateLimitedJson } from "@/lib/public-rate-limit";
import { createServiceClient } from "@/lib/supabase/service";

import { parseAttribution, safeText } from "./attribution";
import { CALLBACK_INPUT } from "./callback";
import { CHANNEL_INPUT, channelInput } from "./channel";
import { LOCALE_INPUT, localeInput } from "./locale";
import { MARKETING_CONSENT_INPUT, marketingConsentInput } from "./marketing-consent";
import { PRODUCT_INPUT, PRODUCT_INVALID, productInput } from "./product";
import { INTAKE_FIELD_ALIASES, INTAKE_MAX_BODY_BYTES, LAST_NAME_FIELD, webhookCustomInputs } from "./webhook-format";
import { HONEYPOT_FIELD, STARTED_AT_FIELD, type IntakeField } from "./fields";
import { INACTIVE_FORM_TEXT, readPublicForm } from "./public-form";
import { checkSubmission, wrongField, type RawValues } from "./public-validate";
import { serverLog } from "@/lib/log-server";
import { floodCaptchaCheck, type FloodCaptcha } from "./flood-captcha-server";

export type IntakeKind = "form" | "webhook";

// What other systems call the fields (CAP-13: shared with the connection guides).
const ALIASES = INTAKE_FIELD_ALIASES;

// A human needs more than this to fill in a form.
const MIN_FILL_MS = 2000;

// FXS-02: a form post is a few fields. Bigger bodies are refused before the
// database, and each field is cut to the length the lead keeps.
export const MAX_BODY_BYTES = INTAKE_MAX_BODY_BYTES;
const MAX_LENGTH: Record<IntakeField, number> = { full_name: 200, phone: 40, email: 254, company_name: 200, message: 5000 };

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};

export function preflight(): Response {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

/** The body as an object; "too_large" past MAX_BODY_BYTES (read in pieces, so a huge body is never held whole). */
async function readBody(request: Request): Promise<Record<string, unknown> | null | "too_large"> {
  const type = request.headers.get("content-type") ?? "";
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) {
    return "too_large";
  }
  const bytes = await readLimited(request);
  if (bytes === "too_large") {
    return bytes;
  }
  try {
    if (type.includes("application/json")) {
      const body: unknown = JSON.parse(new TextDecoder().decode(bytes));
      return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
    }
    if (type.includes("application/x-www-form-urlencoded") || type.includes("multipart/form-data")) {
      const form = await new Response(bytes as unknown as BodyInit, { headers: { "content-type": type } }).formData();
      const out: Record<string, unknown> = {};
      for (const [key, value] of form.entries()) {
        if (typeof value !== "string") continue;
        // a repeated name (several boxes of a multiple choice) becomes a list
        const before = out[key];
        out[key] = before === undefined ? value : Array.isArray(before) ? [...before, value] : [before, value];
      }
      return out;
    }
  } catch {
    return null;
  }
  return null;
}

async function readLimited(request: Request): Promise<Uint8Array | "too_large"> {
  if (!request.body) {
    return new Uint8Array();
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      return "too_large";
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function text(value: unknown): string | null {
  if (Array.isArray(value)) return text(value[0]);
  if (typeof value === "number") return String(value);
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/** The known lead fields from a body, whatever the sender called them. */
export function normalize(body: Record<string, unknown>): Record<IntakeField, string | null> {
  const out = {} as Record<IntakeField, string | null>;
  for (const [field, names] of Object.entries(ALIASES) as Array<[IntakeField, readonly string[]]>) {
    out[field] = names.map((name) => text(body[name])).find((value) => value !== null) ?? null;
  }
  // "first_name" + "last_name" senders
  const last = text(body[LAST_NAME_FIELD]);
  if (out.full_name && last && text(body.first_name) === out.full_name) {
    out.full_name = `${out.full_name} ${last}`;
  }
  for (const field of Object.keys(out) as IntakeField[]) {
    // cut between characters and without control characters or half emoji, so the database never refuses the lead
    out[field] = out[field] === null || out[field] === undefined ? null : safeText(out[field], MAX_LENGTH[field]) || null;
  }
  return out;
}

// FXS-02 for custom values: a few dozen inputs, each cut to what a field can hold
const MAX_CUSTOM_INPUTS = 60;
const MAX_CUSTOM_ITEMS = 50;

/** The cf_<key> inputs of a form post, as the hosted form's checks read them. */
export function customInputs(body: Record<string, unknown>): RawValues {
  const out: RawValues = {};
  const one = (value: unknown): string | null => {
    if (typeof value === "string") return safeText(value, 5000);
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
    if (value === true) return "on";
    return null;
  };
  for (const [key, value] of Object.entries(body)) {
    if (!/^cf_[a-z][a-z0-9_]{0,39}$/.test(key)) continue;
    if (Object.keys(out).length >= MAX_CUSTOM_INPUTS) break;
    if (Array.isArray(value)) {
      out[key] = value.slice(0, MAX_CUSTOM_ITEMS).map(one).filter((v): v is string => v !== null);
    } else {
      const v = one(value);
      if (v !== null) out[key] = v;
    }
  }
  return out;
}

function nonNull(values: Record<string, string | null>): RawValues {
  return Object.fromEntries(Object.entries(values).filter((entry): entry is [string, string] => entry[1] !== null));
}

// field: which form field was wrong, so the hosted form can mark it (FXA-02)
// captcha: CAP-12, the Turnstile site key while the form is flooded and this send carried no valid token
type Reply = { ok: boolean; message: string; redirectUrl?: string | null; field?: string; captcha?: FloodCaptcha };

const MESSAGES = {
  notConfigured: "קליטת הלידים עוד לא הוגדרה במערכת.",
  badRequest: "לא הצלחנו לקרוא את הפרטים שנשלחו.",
  tooLarge: "הפרטים שנשלחו ארוכים מדי.",
  notFound: "הטופס לא נמצא או שאינו פעיל.",
  invalid: "חלק מהפרטים חסרים או לא תקינים. יש למלא שם, טלפון או אימייל, ואת כל שדות החובה.",
  rateLimited: RATE_LIMITED_TEXT,
  unavailable: "לא ניתן לשלוח את הטופס כרגע.",
  error: "משהו השתבש. נסו שוב בעוד רגע.",
  thanks: "תודה! קיבלנו את הפרטים ונחזור אליכם בהקדם.",
  callbackPast: "השעה שבחרתם כבר עברה. בחרו שעה אחרת.",
  callbackInvalid: "בחרו מהרשימה מתי נוח שנחזור אליכם.",
};

/**
 * One submission from a public form (kind 'form') or a webhook (kind 'webhook').
 * Answers JSON, or a redirect for a classic HTML form post from another site.
 */
export async function handleIntake(
  request: Request,
  token: string,
  kind: IntakeKind,
  // LND-20's contact route checked Turnstile itself (always, action contact), so the flood check is not asked again
  options: { captchaChecked?: boolean } = {},
): Promise<Response> {
  const wantsRedirect = kind === "form" && (request.headers.get("accept") ?? "").includes("text/html");
  const respond = (status: number, reply: Reply) => {
    if (wantsRedirect && reply.ok && reply.redirectUrl) {
      return Response.redirect(reply.redirectUrl, 303);
    }
    return Response.json(reply, { status, headers: kind === "form" ? CORS_HEADERS : undefined });
  };
  // OPS-02: every rate refusal of a public path is the same answer (429, Retry-After, never cached)
  const rateLimited = () => rateLimitedJson({ ok: false, message: MESSAGES.rateLimited }, { headers: kind === "form" ? CORS_HEADERS : undefined });

  if (!/^[0-9a-f]{32}$/.test(token)) {
    return respond(404, { ok: false, message: MESSAGES.notFound });
  }
  const service = createServiceClient();
  if (!service) {
    return respond(503, { ok: false, message: MESSAGES.notConfigured });
  }
  const body = await readBody(request);
  // FXS-11: keyed with the server's secret (the form's public token alone was a salt anyone could use) and scoped to
  // the form; the database clears it after the rate-limit window. Without the secret: no hash, the lead still comes in.
  const ipHash = keyedIpHash(clientIp(request.headers), "intake", token);
  if (body === "too_large") {
    // still counted against the sender's rate limit: logged as spam with nothing in it
    await service.rpc("intake_submit", { p_token: token, p_kind: kind, p_payload: {}, p_ip_hash: ipHash, p_user_agent: null, p_is_spam: true });
    return respond(413, { ok: false, message: MESSAGES.tooLarge });
  }
  if (!body) {
    return respond(400, { ok: false, message: MESSAGES.badRequest });
  }

  // CAP-12 (owner (509) א): only while the database calls this form flooded, the send needs a valid Turnstile token. A refused
  // send is counted like spam (nothing of it is kept), so the flood holds while refused sends keep coming.
  if (kind === "form" && !options.captchaChecked) {
    const flood = await floodCaptchaCheck(
      "form",
      token,
      () => service.rpc("public_form_captcha_needed", { p_kind: "form", p_token: token, p_ip_hash: ipHash }),
      body,
      clientIp(request.headers),
    );
    if (!flood.ok) {
      const { error } = await service.rpc("intake_submit", { p_token: token, p_kind: kind, p_payload: {}, p_ip_hash: ipHash, p_user_agent: null, p_is_spam: true });
      // review: the submit's own "not found", "closed" and rate-limit answers win over the CAPTCHA refusal
      if (error?.code === "P0002") return respond(404, { ok: false, message: MESSAGES.notFound });
      if (error?.code === "P0001" && error.hint === "rate_limited") return rateLimited();
      if (error?.code === "P0001") return respond(403, { ok: false, message: MESSAGES.unavailable });
      // a classic HTML post (another site's own form) cannot draw the widget: back to the hosted form, which draws it
      if (wantsRedirect) return Response.redirect(new URL(`/f/${token}`, request.url).toString(), 303);
      return respond(403, { ok: false, message: flood.message, captcha: flood.captcha });
    }
  }

  // Spam checks of the hosted form: a hidden field a person never fills, and
  // a fill time no person manages. Spam is logged and answered like success.
  let isSpam = false;
  if (kind === "form") {
    const startedAt = Number(body[STARTED_AT_FIELD]);
    isSpam = text(body[HONEYPOT_FIELD]) !== null || (Number.isFinite(startedAt) && startedAt > 0 && Date.now() - startedAt < MIN_FILL_MS);
  }

  let fields: Record<string, unknown> = normalize(body);
  if (kind === "webhook") {
    // CAP-13 / owner (819) ב: the other fields, by the sender's names; the database maps them to the business's lead fields
    // by cf:<key> or label, judges each value, and lists what no field took in the lead's message
    fields = { ...fields, custom: webhookCustomInputs(body) };
  }
  if (kind === "form" && !isSpam) {
    // CAP-01: the form's own fields, conditions and custom fields, checked as
    // the hosted form checks them; the database checks again
    const form = await readPublicForm(service, token);
    // a business whose public pages are closed: refused before intake_submit, so nothing is stored
    if (form === "inactive") {
      return respond(403, { ok: false, message: `${INACTIVE_FORM_TEXT}.` });
    }
    // never for this read (it sends no sender), kept so every answer of intake_form has its reply
    if (form === "rate-limited") {
      return rateLimited();
    }
    if (!form) {
      return respond(404, { ok: false, message: MESSAGES.notFound });
    }
    const checked = checkSubmission(form.fields, { ...customInputs(body), ...nonNull(normalize(body)) });
    const wrong = Object.entries(checked.errors)[0];
    if (wrong) {
      return respond(400, { ok: false, message: wrong[1], field: wrong[0] });
    }
    // LEAD-04 / CAP-08: one of the offered products, only when the form asks (the database checks again)
    const product = form.products ? productInput(text(body[PRODUCT_INPUT])?.slice(0, 64), form.products) : null;
    if (product === "invalid") {
      return respond(400, { ok: false, message: PRODUCT_INVALID, field: PRODUCT_INPUT });
    }
    // SPD-05: the call-back choice; the database uses it only when the form asks, and checks it
    fields = {
      ...checked.builtins,
      custom: checked.custom,
      callback: text(body[CALLBACK_INPUT])?.slice(0, 40) ?? null,
      // CON-10: one of the four channels, only when the form asks (the database checks both again)
      preferred_channel: form.channelChoice ? channelInput(text(body[CHANNEL_INPUT])) : null,
      // CAP-08: one of the contacts' languages, only when the form asks (checked again by the database)
      preferred_locale: form.localeChoice ? localeInput(text(body[LOCALE_INPUT])) : null,
      [PRODUCT_INPUT]: product,
      // CAP-07 / CNS-04: the ticked marketing-consent boxes, only those the form shows (the database checks again)
      [MARKETING_CONSENT_INPUT]: marketingConsentInput(body[MARKETING_CONSENT_INPUT], form.marketingConsent),
    };
  }

  const { data, error } = await service.rpc("intake_submit", {
    p_token: token,
    p_kind: kind,
    // CAP-02: utm_*, click ids and page addresses ride along; the database keeps them on a new lead only
    p_payload: { ...fields, attribution: parseAttribution(body) } as unknown as Json,
    p_ip_hash: ipHash,
    p_user_agent: request.headers.get("user-agent")?.slice(0, 300) ?? null,
    p_is_spam: isSpam,
  });

  if (error) {
    if (error.code === "P0002") return respond(404, { ok: false, message: MESSAGES.notFound });
    if (error.hint === "callback:past") return respond(400, { ok: false, message: MESSAGES.callbackPast, field: CALLBACK_INPUT });
    if (error.hint === "callback:invalid") return respond(400, { ok: false, message: MESSAGES.callbackInvalid, field: CALLBACK_INPUT });
    if (error.hint === "requested_product:invalid") return respond(400, { ok: false, message: PRODUCT_INVALID, field: PRODUCT_INPUT });
    if (error.code === "22023" || error.code === "23514") return respond(400, { ok: false, message: MESSAGES.invalid, field: wrongField(error.message) });
    if (error.code === "P0001" && error.hint === "rate_limited") return rateLimited();
    if (error.code === "P0001") return respond(403, { ok: false, message: MESSAGES.unavailable });
    await serverLog("error", "intake.submit_failed", { code: error.code, error: error.message });
    return respond(500, { ok: false, message: MESSAGES.error });
  }

  const result = (data ?? {}) as { success_message?: string | null; redirect_url?: string | null };
  return respond(200, { ok: true, message: result.success_message || MESSAGES.thanks, redirectUrl: result.redirect_url ?? null });
}

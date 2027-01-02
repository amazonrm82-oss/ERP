import "server-only";

import { createHash } from "node:crypto";

import { turnstileSiteKey, verifyTurnstileFor } from "@/features/auth/turnstile-server";
import { FLOOD_CAPTCHA_NEEDED, TURNSTILE_ACTIONS, TURNSTILE_FIELD, type TurnstileAction } from "@/features/auth/turnstile";
import { serverLog } from "@/lib/log-server";

// CAP-12 (owner (509) א, 25 November 2026): Cloudflare Turnstile on the four public forms, ONLY during a flood. The database
// decides through public.public_form_captcha_needed (service_role only, a boolean only): in the last 10 minutes the sender has
// 5 submissions on the form (half of intake_submit's 10), or the form has 50 from anyone. While it holds, the page draws the
// widget and the submit route requires a valid token for that request; otherwise nothing changes for visitors.
// This file reads no key, makes no client and is handed none (RVW-104): each of the four public-server files of the
// service-key allow-list calls public_form_captcha_needed itself and hands in only a function that asks it (`asked`). The
// Turnstile secret stays in src/features/auth/turnstile-server.ts.
// - Without both Turnstile keys: nothing is shown or checked, and the database is not even asked.
// - The flood read fails: no CAPTCHA (one redacted line a minute); the submit's own limits still hold.
// - Cloudflare cannot be asked: the form passes (as the sign-in; passesWhenUnavailable). A missing or malformed token while
//   the CAPTCHA is required is always refused.

/** The form behind a public link, as public_form_captcha_needed names it. */
export type FloodFormKind = "form" | "widget" | "card" | "page" | "landing";

/** The Turnstile action of each form: a token is accepted only for the form it was made on. */
export const FLOOD_ACTIONS: Record<FloodFormKind, TurnstileAction> = {
  form: TURNSTILE_ACTIONS.publicForm,
  widget: TURNSTILE_ACTIONS.siteWidget,
  card: TURNSTILE_ACTIONS.businessCard,
  page: TURNSTILE_ACTIONS.businessPage,
  landing: TURNSTILE_ACTIONS.landingPage,
};

/**
 * The token's form (Turnstile's cData): the first 16 hex of SHA-256 of the kind and the link's token. It reveals nothing the
 * link does not already carry, and a token made on one form is refused on every other (verifyTurnstileFor compares siteverify's
 * `cdata` with it).
 */
export function floodCaptchaBinding(kind: FloodFormKind, token: string): string {
  return createHash("sha256").update(`cap12:${kind}:${token}`, "utf8").digest("hex").slice(0, 16);
}

/** What a public form needs to draw the widget: the site key and the form's binding. */
export type FloodCaptcha = { siteKey: string; cData: string };

/** The answer of public_form_captcha_needed, as PostgREST gives it. */
export type FloodAnswer = { data: unknown; error: { code?: string } | null };

/** Asks the database (one call of public.public_form_captcha_needed, made in the caller's own file). */
export type FloodAsk = () => PromiseLike<FloodAnswer>;

/** Whether the answer calls the form flooded. A failed read is "no" (fail open on the database, logged once a minute). */
export async function floodedFrom(answer: FloodAnswer, kind: FloodFormKind): Promise<boolean> {
  if (answer.error) {
    await noteReadFailure(kind, answer.error.code);
    return false;
  }
  return answer.data === true;
}

/** The widget's site key and binding while the form is flooded and both keys are set, else null (no widget). */
export async function floodCaptchaSiteKey(kind: FloodFormKind, token: string, asked: FloodAsk): Promise<FloodCaptcha | null> {
  const siteKey = turnstileSiteKey();
  if (!siteKey) return null;
  return (await floodedFrom(await asked(), kind)) ? { siteKey, cData: floodCaptchaBinding(kind, token) } : null;
}

export type FloodCheck = { ok: true } | { ok: false; message: string; captcha: FloodCaptcha; missing: boolean };

/**
 * The submit route's check, before the submission reaches intake_submit: ok while the keys are not set or the form is not
 * flooded (the body's token, if any, is not looked at); else the token in `cf-turnstile-response` must pass. A refusal
 * carries the site key, so a page that was drawn before the flood began can show the widget now.
 */
export async function floodCaptchaCheck(
  kind: FloodFormKind,
  token: string,
  asked: FloodAsk,
  body: Record<string, unknown>,
  ip: string | null,
  fetchImpl?: typeof fetch,
): Promise<FloodCheck> {
  const siteKey = turnstileSiteKey();
  if (!siteKey) return { ok: true };
  if (!(await floodedFrom(await asked(), kind))) return { ok: true };
  const cData = floodCaptchaBinding(kind, token);
  const check = await verifyTurnstileFor(body[TURNSTILE_FIELD], FLOOD_ACTIONS[kind], ip, fetchImpl, cData);
  if (check.ok) return { ok: true };
  return { ok: false, message: check.missing ? FLOOD_CAPTCHA_NEEDED : check.message, captcha: { siteKey, cData }, missing: check.missing };
}

const lastLogged = new Map<string, number>();

async function noteReadFailure(kind: FloodFormKind, code: string | undefined) {
  const now = Date.now();
  const last = lastLogged.get(kind);
  if (last !== undefined && now - last < 60_000) return;
  lastLogged.set(kind, now);
  await serverLog("warn", "intake.flood_read_failed", { what: kind, code });
}

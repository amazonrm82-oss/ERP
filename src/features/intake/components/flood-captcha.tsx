"use client";

import { TurnstileWidget } from "@/features/auth/components/turnstile-widget";
import type { TurnstileAction } from "@/features/auth/turnstile";

/** CAP-12: what a refused send or the page hands the form (FloodCaptcha of ../flood-captcha-server.ts). */
export type FloodCaptchaKey = { siteKey: string; cData: string };

/** CAP-12: the line above the widget while a public form asks for the check. */
export const FLOOD_CAPTCHA_NOTE = "הטופס מקבל הרבה פניות כרגע, לכן יש לפני השליחה בדיקת אבטחה קצרה.";

/**
 * CAP-12 (owner (509) א): Cloudflare Turnstile on a public form, drawn only while the server says the form is flooded: the
 * page passes the site key when it was drawn during a flood, or the form takes it from a refused send's `captcha`. The widget
 * writes its token into the hidden field `cf-turnstile-response` inside the form; the route checks it with our server. A token
 * is used by every answer of the route, so the widget is reset after each one (`answer`).
 */
// captcha: the site key and the form's binding (Turnstile's cData; a token made here is good on this form only)
export function FloodCaptcha({ captcha, action, answer }: { captcha: FloodCaptchaKey | null; action: TurnstileAction; answer: { ok: boolean } | null }) {
  if (!captcha) return null;
  return (
    <div className="space-y-2">
      <p className="text-sm text-ink-soft">{FLOOD_CAPTCHA_NOTE}</p>
      <TurnstileWidget siteKey={captcha.siteKey} action={action} cData={captcha.cData} resetSignal={answer} />
    </div>
  );
}

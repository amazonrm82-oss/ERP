// Cloudflare Turnstile on the sign-in, sign-up and forgot-password forms and the landing page's contact form (owner (275) א,
// (340) ב; FXS-12: with the project's secret key Supabase Auth skips its own CAPTCHA, so OUR server verifies the token before
// any Auth call; Supabase's CAPTCHA protection stays off). This file holds only what both sides share: no key, no secret. The
// secret is read only by ./turnstile-server.ts; the site key reaches every form as a prop from its server page
// (`turnstileSiteKey()`), only while both keys are set (RVW-99).

// The security check failed, or could not be done (re-exported by src/lib/errors.ts)
export const CAPTCHA_FAILED = "בדיקת האבטחה לא הושלמה. חכו שהבדיקה מעל הכפתור תסתיים ונסו שוב.";
export const CAPTCHA_UNAVAILABLE = "לא הצלחנו להשלים את בדיקת האבטחה כרגע. נסו שוב בעוד דקה.";

/** CAP-12: a public form asks for the check while it receives many inquiries (shown above the widget, after a refused send). */
export const FLOOD_CAPTCHA_NEEDED = "הטופס מקבל הרבה פניות כרגע. השלימו את בדיקת האבטחה שמעל הכפתור ושלחו שוב.";

/** The official script, explicit rendering (the widget is drawn by ./components/turnstile-widget.tsx). */
export const TURNSTILE_SCRIPT_URL = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

/** The origin the script and the challenge frame come from (the CSP of the three pages names it, nothing wider). */
export const TURNSTILE_ORIGIN = "https://challenges.cloudflare.com";

/** The hidden field the widget writes its token into (Turnstile's default name). */
export const TURNSTILE_FIELD = "cf-turnstile-response";

/** The action each form's widget carries; the server accepts a token only for the same form. */
// `resend`: sign-up's "send again" of the confirmation email (behaves like sign-up)
// `contact`: the landing page's "נחזור אליכם" form (LND-20 v2), which then goes through the ordinary public intake; like
// sign-in, it passes while Cloudflare cannot be asked (owner (340) ב, `passesWhenUnavailable` in ./turnstile-server.ts)
// `magic_link`: USR-10's "כניסה בקישור למייל" on /login; like the reset email it is refused while Cloudflare cannot be asked
export const TURNSTILE_ACTIONS = {
  signIn: "login",
  signUp: "signup",
  forgotPassword: "forgot_password",
  resend: "resend",
  contact: "contact",
  magicLink: "magic_link",
  // CAP-12 (owner (509) א): the four public forms, only while the database says the form is flooded
  // (public.public_form_captcha_needed; src/features/intake/flood-captcha-server.ts); like sign-in they pass while Cloudflare
  // cannot be asked
  publicForm: "public_form",
  siteWidget: "widget_form",
  businessCard: "card_form",
  businessPage: "page_form",
  landingPage: "landing_form",
} as const;

export type TurnstileAction = (typeof TURNSTILE_ACTIONS)[keyof typeof TURNSTILE_ACTIONS];

/** The widget's theme from the page's own (data-theme on <html>, kept by src/features/theme): dark or light, never by the device alone. */
export function turnstileTheme(dataTheme: string | null | undefined): "dark" | "light" {
  return dataTheme === "dark" ? "dark" : "light";
}

/**
 * Whether a form's answer used up the widget's token, so the widget must be reset. The actions check the token only after the
 * form's fields pass (zod), and a field-validation failure is the only answer carrying `fieldErrors`; that answer leaves the
 * token unused, so the user can fix the field and send again at once.
 */
export function turnstileTokenUsed(state: { ok: boolean; fieldErrors?: Record<string, string> } | null | undefined): boolean {
  if (!state) return false;
  return !(state.ok === false && state.fieldErrors && Object.keys(state.fieldErrors).length > 0);
}

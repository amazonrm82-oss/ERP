// LND-13's sender (owner (491) א): the ONE email to an address left on the landing page's "notify me" list, sent when its plan
// is available, and its unsubscribe link. Pure: shared by the worker's handler, the stop page and its route (no server-only
// imports). The text is fixed (no business edits it), Mexuz's own, and a DRAFT until the language editor and the lawyer go
// over it (WAITLIST_EMAIL_WORDING names the version). It carries the address's own stop link and the RFC 8058 header.

import { emailSiteOriginOk } from "@/lib/email-site-origin";

/** The version of the fixed text below (DRAFT). */
export const WAITLIST_EMAIL_WORDING = "waitlist-draft-1";

/** A stop token: 64 base64url characters (public.waitlist_job_compose). */
export const WAITLIST_STOP_TOKEN = /^[A-Za-z0-9_-]{64}$/;

export const waitlistStopPagePath = (token: string) => `/f/waitlist-stop/${token}`;
export const waitlistStopSubmitPath = (token: string) => `/api/forms/waitlist-stop/${token}`;

/** What public.waitlist_job_compose answered: the address, the plan's key and public name and the row's stop token. */
export type WaitlistComposed =
  | { ok: true; to: string; planKey: string; planName: string; stopToken: string }
  | { ok: false; code: string };

const CODE = /^[a-z_]{1,40}$/;
const PLAN_KEY = /^[a-z0-9_]{1,40}$/;

export function parseWaitlistComposed(data: unknown): WaitlistComposed | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const r = data as Record<string, unknown>;
  if (typeof r.refused === "string") return CODE.test(r.refused) ? { ok: false, code: r.refused } : null;
  if (typeof r.to !== "string" || typeof r.plan_key !== "string" || typeof r.plan_name !== "string") return null;
  if (typeof r.unsubscribe_token !== "string" || !WAITLIST_STOP_TOKEN.test(r.unsubscribe_token)) return null;
  if (!PLAN_KEY.test(r.plan_key)) return null;
  return { ok: true, to: r.to, planKey: r.plan_key, planName: r.plan_name, stopToken: r.unsubscribe_token };
}

// control, direction and zero-width characters never reach the subject or the text
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/gu;

/** The plan's public name as the email writes it: cleaned, one line, at most 60 characters; the neutral word when empty. */
export function waitlistPlanName(name: string): string {
  const clean = Array.from(name.replace(UNSAFE, " ").replace(/\s+/gu, " ").trim()).slice(0, 60).join("").trim();
  return clean === "" ? "המסלול" : clean;
}

export type WaitlistEmail = {
  subject: string;
  text: string;
  /** the exact https links the text holds (only they become clickable) */
  links: string[];
  /** RFC 8058: where a mail program's one-click unsubscribe posts */
  listUnsubscribe: string;
};

/**
 * The email (DRAFT, waitlist-draft-1). `origin` is the site's address without a trailing slash; null when it is not a plain
 * http(s) origin or a part is malformed (the handler then sends nothing).
 */
export function buildWaitlistEmail(input: { origin: string; planKey: string; planName: string; stopToken: string }): WaitlistEmail | null {
  if (!emailSiteOriginOk(input.origin)) return null;
  if (!PLAN_KEY.test(input.planKey) || !WAITLIST_STOP_TOKEN.test(input.stopToken)) return null;
  const plan = waitlistPlanName(input.planName);
  const signup = `${input.origin}/signup?plan=${input.planKey}`;
  const stopPage = `${input.origin}${waitlistStopPagePath(input.stopToken)}`;
  const text = [
    "שלום,",
    "",
    `ביקשתם שנודיע לכם כשהמסלול ${plan} במקסוז ייפתח. הוא פתוח עכשיו להרשמה:`,
    signup,
    "",
    "זו ההודעה היחידה שנשלח לכם בעניין הזה. אחרי השליחה הכתובת שלכם נמחקת מהרשימה.",
    "",
    "להסרה מהרשימה:",
    stopPage,
    "",
    "מקסוז",
  ].join("\n");
  return {
    subject: `פרסומת: המסלול ${plan} פתוח עכשיו במקסוז`,
    text,
    links: [signup, stopPage],
    listUnsubscribe: `${input.origin}${waitlistStopSubmitPath(input.stopToken)}`,
  };
}

export const WAITLIST_STOP_TEXTS = {
  title: "הסרה מרשימת העדכונים",
  preview: "הסרה מרשימת העדכונים",
  previewDescription: "קישור אישי להסרה מרשימת העדכונים של מקסוז.",
  intro: (plan: string) => `הכתובת שלכם ברשימת העדכונים על המסלול ${waitlistPlanName(plan)} במקסוז. אפשר להסיר אותה כאן בלחיצה אחת.`,
  button: "הסרה מהרשימה",
  pending: "מסירים…",
  removed: "הכתובת הוסרה מהרשימה.",
  removedLine: "לא נשלח אליה דבר נוסף בעניין הזה.",
  notFound: "הקישור אינו זמין. כתובת שקיבלה את ההודעה נמחקת מהרשימה אחרי השליחה, ולא נשלח אליה דבר נוסף.",
  notConfigured: "הדף אינו זמין כרגע.",
  error: "משהו השתבש. נסו שוב בעוד רגע.",
  offline: "אין חיבור לשרת כרגע. בדקו את החיבור לאינטרנט ונסו שוב.",
} as const;

// USR-02 (owner (823) ב): the fixed text of a notification email to a member of staff. Pure. A service text only (no offer, no
// unsubscribe header): it says what happened (a new lead, a mention, an assigned task), the record's name (a generic text in
// sensitive mode), and links into the app,
// where the details are read under the person's own rights. Never a customer's phone, email, a note's body or a mention's text: the composer
// (public.notify_email_compose) answers none. DRAFT wording until the lawyer and the language editor go over it
// (NOTIFY_EMAIL_WORDING names the version).

import { NEUTRAL_BUSINESS_NAME, signupBusinessName } from "@/features/signup-emails/email";
import { SUPPORT_PHONE } from "@/lib/support-phone";

export const NOTIFY_EMAIL_WORDING = "notify-email-draft-1";

/** = app.notify_email_kinds() and the check constraint digest_settings_notify_email_kinds. */
export const NOTIFY_EMAIL_KINDS = ["lead_new", "mention", "assigned"] as const;
export type NotifyEmailKind = (typeof NOTIFY_EMAIL_KINDS)[number];

export const NOTIFY_EMAIL_RECORD_TYPES = ["lead", "contact", "company", "deal", "task"] as const;
export type NotifyEmailRecordType = (typeof NOTIFY_EMAIL_RECORD_TYPES)[number];

/** The switches on the notification settings screen, one per kind. */
export const NOTIFY_EMAIL_LABELS: Record<NotifyEmailKind, string> = {
  lead_new: "ליד חדש נכנס אליי",
  mention: "הזכירו אותי בהערה",
  assigned: "הוקצתה לי משימה",
};

export function isNotifyEmailKind(value: unknown): value is NotifyEmailKind {
  return typeof value === "string" && (NOTIFY_EMAIL_KINDS as readonly string[]).includes(value);
}

const RECORD_WORD: Record<NotifyEmailRecordType, string> = {
  lead: "ליד",
  contact: "איש קשר",
  company: "חברה",
  deal: "עסקה",
  task: "משימה",
};

/**
 * = app.notify_email_has_phone, one explicit rule that never depends on locale: after NFKC a character is a digit when it is
 * 0-9, U+0660-0669 or U+06F0-06F9; it breaks a run when it is A-Z, a-z, U+00C0-024F (Latin with accents), U+05D0-05EA
 * (Hebrew letters), U+0620-064A or U+0671-06D3 (Arabic letters); every other character (separators, niqqud, harakat, other
 * scripts, and U+00D7, U+00F7 and the tatweel U+0640 inside those ranges) is removed and joins the run. A run of 7 or more digits is a phone, and such a name is never sent
 * (owner (849) ב: never a phone).
 */
export function holdsPhone(text: string): boolean {
  const kept = text
    .normalize("NFKC")
    .replace(/[^A-Za-z0-9\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u024F\u05D0-\u05EA\u0620-\u063F\u0641-\u064A\u0660-\u0669\u0671-\u06D3\u06F0-\u06F9]/gu, "");
  return /[0-9\u0660-\u0669\u06F0-\u06F9]{7,}/u.test(kept);
}

export type NotifyEmailInput = {
  kind: NotifyEmailKind;
  businessName: string;
  recordType: NotifyEmailRecordType;
  /** owner (849) ב: the record's name or the task's title as the composer answered it; null = a generic email (sensitive
   *  mode, or a name that held a link) */
  recordName: string | null;
  /** the absolute link into the app */
  link: string;
};

export type NotifyEmail = { subject: string; text: string; links: string[] };

/**
 * The email, or null for an input it cannot write. Owner (849) ב: with a name, it says what happened and names the record (a
 * customer's name or a task's title, never a phone, an email, a note's body or a mention's text); without one (sensitive
 * mode) it is generic. The link to the record is always there.
 */
export function buildNotifyEmail(input: NotifyEmailInput): NotifyEmail | null {
  if (!isNotifyEmailKind(input.kind) || !(NOTIFY_EMAIL_RECORD_TYPES as readonly string[]).includes(input.recordType)) return null;
  if (!/^https?:\/\/[^\s]+$/.test(input.link)) return null;
  const business = signupBusinessName(input.businessName);
  const of = business === NEUTRAL_BUSINESS_NAME ? "העסק" : business;
  const cleaned = input.recordName === null ? NEUTRAL_BUSINESS_NAME : signupBusinessName(input.recordName);
  const name = cleaned === NEUTRAL_BUSINESS_NAME || holdsPhone(cleaned) ? null : cleaned;
  const word = RECORD_WORD[input.recordType];
  const subject = (
    name
      ? input.kind === "lead_new"
        ? `ליד חדש ב${of}: ${name}`
        : input.kind === "mention"
          ? `הזכירו אתכם ב${of}: ${name}`
          : `הוקצתה לכם משימה ב${of}: ${name}`
      : input.kind === "lead_new"
        ? `ליד חדש ממתין לכם ב${of}`
        : input.kind === "mention"
          ? `הוזכרתם בהערה ב${of}`
          : `הוקצתה לכם משימה ב${of}`
  ).slice(0, 255);
  const line = name
    ? input.kind === "lead_new"
      ? `נכנס אליכם ליד חדש במקסוז: ${name}.`
      : input.kind === "mention"
        ? `הזכירו אתכם בהערה על ${word} "${name}" במקסוז.`
        : `הוקצתה לכם משימה במקסוז: ${name}.`
    : input.kind === "lead_new"
      ? "ליד חדש ממתין לכם במקסוז."
      : input.kind === "mention"
        ? "הוזכרתם בהערה במקסוז."
        : "הוקצתה לכם משימה במקסוז.";
  const text = [
    "שלום,",
    line,
    "הפרטים במערכת:",
    input.link,
    "",
    "—",
    `המייל נשלח כי ביקשתם לקבל התראות כאלה במייל מ${of}. אפשר לכבות אותן בהגדרות ההתראות שבחשבון שלכם במקסוז. זו הודעת שירות, לא פרסומת. לשאלות: ${SUPPORT_PHONE}.`,
  ].join("\n");
  return { subject, text, links: [input.link] };
}

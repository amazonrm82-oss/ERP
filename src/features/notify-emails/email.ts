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
 * = app.notify_email_has_phone: after NFKC every character that is not a letter or a digit is removed (any separator, dash,
 * maqaf, slash, zero-width or no-break space), then a run of 7 or more digits (ASCII, Arabic-Indic or extended Arabic-Indic)
 * is a phone; letters still break a run. Such a name is never sent (owner (849) ב: never a phone).
 */
export function holdsPhone(text: string): boolean {
  return /[0-9\u0660-\u0669\u06F0-\u06F9]{7,}/.test(text.normalize("NFKC").replace(/[^\p{L}\p{Nd}]/gu, ""));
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

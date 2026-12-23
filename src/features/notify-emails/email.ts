// USR-02 (owner (823) ב): the fixed text of a notification email to a member of staff. Pure. A service text only (no offer, no
// unsubscribe header): it says what happened (a new lead, a mention, an assigned task), the record's type, and links into the app,
// where the details are read under the person's own rights. Never a customer's name, phone, email or note, or a task's title: the composer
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

export type NotifyEmailInput = {
  kind: NotifyEmailKind;
  businessName: string;
  recordType: NotifyEmailRecordType;
  /** the absolute link into the app */
  link: string;
};

export type NotifyEmail = { subject: string; text: string; links: string[] };

/**
 * The email, or null for an input it cannot write. It names no customer and no task title (the lead's safe side while the
 * owner's question is open): only what happened, the record's type and the link; the details are read in the app.
 */
export function buildNotifyEmail(input: NotifyEmailInput): NotifyEmail | null {
  if (!isNotifyEmailKind(input.kind) || !(NOTIFY_EMAIL_RECORD_TYPES as readonly string[]).includes(input.recordType)) return null;
  if (!/^https?:\/\/[^\s]+$/.test(input.link)) return null;
  const business = signupBusinessName(input.businessName);
  const of = business === NEUTRAL_BUSINESS_NAME ? "העסק" : business;
  const word = RECORD_WORD[input.recordType];
  const subject = (
    input.kind === "lead_new" ? `ליד חדש ב${of}` : input.kind === "mention" ? `הזכירו אתכם ב${of}` : `הוקצתה לכם משימה ב${of}`
  ).slice(0, 255);
  const line =
    input.kind === "lead_new"
      ? "נכנס אליכם ליד חדש במקסוז."
      : input.kind === "mention"
        ? `הזכירו אתכם בהערה על ${word} במקסוז.`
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

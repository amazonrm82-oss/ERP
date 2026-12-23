// USR-02 (owner (823) ב): the fixed text of a notification email to a member of staff. Pure. A service text only (no offer, no
// unsubscribe header): it says what happened (a new lead, a mention, an assigned task), names the record and links into the app,
// where the details are read under the person's own rights. Never a customer's phone, email or note: the composer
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
  lead: "הליד",
  contact: "איש הקשר",
  company: "החברה",
  deal: "העסקה",
  task: "המשימה",
};

export type NotifyEmailInput = {
  kind: NotifyEmailKind;
  businessName: string;
  recordType: NotifyEmailRecordType;
  /** the record's name as the composer answered it (null = not sent: empty, or it held a link) */
  recordName: string | null;
  /** the absolute link into the app */
  link: string;
};

export type NotifyEmail = { subject: string; text: string; links: string[] };

/** The email, or null for an input it cannot write. */
export function buildNotifyEmail(input: NotifyEmailInput): NotifyEmail | null {
  if (!isNotifyEmailKind(input.kind) || !(NOTIFY_EMAIL_RECORD_TYPES as readonly string[]).includes(input.recordType)) return null;
  if (!/^https?:\/\/[^\s]+$/.test(input.link)) return null;
  const business = signupBusinessName(input.businessName);
  const of = business === NEUTRAL_BUSINESS_NAME ? "העסק" : business;
  const cleaned = input.recordName === null ? NEUTRAL_BUSINESS_NAME : signupBusinessName(input.recordName);
  const name = cleaned === NEUTRAL_BUSINESS_NAME ? null : cleaned;
  const word = RECORD_WORD[input.recordType];
  const named = name ? `${word} "${name}"` : word;
  const subject = (
    input.kind === "lead_new"
      ? `ליד חדש ב${of}${name ? `: ${name}` : ""}`
      : input.kind === "mention"
        ? `הזכירו אתכם ב${of}`
        : `הוקצתה לכם משימה ב${of}${name ? `: ${name}` : ""}`
  ).slice(0, 255);
  const line =
    input.kind === "lead_new"
      ? `נכנס אליכם ליד חדש במקסוז: ${named}.`
      : input.kind === "mention"
        ? `הזכירו אתכם בהערה על ${named} במקסוז.`
        : `הוקצתה לכם משימה במקסוז: ${named}.`;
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

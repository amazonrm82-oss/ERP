// EML-02: an email to the customer from the record's card, from an email template, with the record's files and content
// library files (LIB-01) attached. It
// is queued as an OPS-04 message.send job by public.record_email_send (migration record_email), which judges everything
// again; these are the dialog's own rules and texts, kept equal to the database's (tests/unit/record-email.test.ts reads
// the migration).

import type { TemplateLanguage } from "@/features/message-templates/customer-language";
import { marketingEnvelope } from "@/features/message-templates/envelope";
import { fillMessage, unfilledMergeFields, type MergeValues } from "@/features/message-templates/fields";
import { previewValues } from "@/features/message-templates/values-english";
import type { MessageType } from "@/features/messaging/providers/types";

import { bodyWithSignatureMark, SIGNATURE_MARK } from "./signature";

export const RECORD_EMAIL_KINDS = ["lead", "contact", "deal"] as const;
export type RecordEmailKind = (typeof RECORD_EMAIL_KINDS)[number];

/** = app.record_email_max_files() */
export const RECORD_EMAIL_MAX_FILES = 5;
/** = app.record_email_max_bytes(): 10 MB together */
export const RECORD_EMAIL_MAX_BYTES = 10 * 1024 * 1024;
/**
 * = app.record_email_service_types(): the service types a card may send (owner (194) א); collection only for whoever
 * records payments (app.can_record_payments). A meeting reminder (CAL-12), a verification code and a punch card notice
 * carry their own context and are sent by their own senders only. Every other type is marketing and is sent only with the
 * customer's consent (the queue's send check).
 */
export const CARD_SERVICE_TYPES = ["requested_document", "collection"] as const satisfies readonly MessageType[];

export type CardTemplate = {
  id: string;
  name: string;
  channel: string;
  messageType: MessageType;
  subject: string | null;
  body: string;
  isActive: boolean;
  // SGN-03 review M1: a template the system sends itself (notice_kind) is never offered on a card
  noticeKind?: string | null;
  // HEB-07: 'en' = an English template (its marketing envelope is in English); anything else Hebrew
  locale?: string | null;
};

/** The templates the dialog offers: active email templates of marketing or a card's service type (collection only for a payment recorder). */
export function cardEmailTemplates<T extends CardTemplate>(templates: readonly T[], canRecordPayments: boolean): T[] {
  return templates.filter(
    (t) =>
      t.channel === "email" &&
      t.isActive &&
      !t.noticeKind &&
      (t.messageType === "marketing" ||
        ((CARD_SERVICE_TYPES as readonly string[]).includes(t.messageType) && (t.messageType !== "collection" || canRecordPayments))),
  );
}

export type PickableFile = { id: string; name: string; sizeBytes: number };

/**
 * Why the picked files cannot go (null = they can): the count and the total size of the record's files and the library's
 * files together, as the database counts them. A library file is picked by its item's id.
 */
export function fileSelectionProblem(
  files: readonly PickableFile[],
  picked: readonly string[],
  library: readonly PickableFile[] = [],
  pickedLibrary: readonly string[] = [],
): string | null {
  const ids = [...new Set(picked)];
  const libraryIds = [...new Set(pickedLibrary)];
  if (ids.length + libraryIds.length > RECORD_EMAIL_MAX_FILES) return `אפשר לצרף עד ${RECORD_EMAIL_MAX_FILES} קבצים לאימייל אחד.`;
  const byId = new Map(files.map((f) => [f.id, f]));
  const libraryById = new Map(library.map((f) => [f.id, f]));
  if (ids.some((id) => !byId.has(id))) return "אחד הקבצים כבר לא ברשומה. רעננו את הדף ובחרו שוב.";
  if (libraryIds.some((id) => !libraryById.has(id))) return "אחד הקבצים מהספרייה כבר לא זמין. רעננו את הדף ובחרו שוב.";
  const total =
    ids.reduce((sum, id) => sum + (byId.get(id)?.sizeBytes ?? 0), 0) + libraryIds.reduce((sum, id) => sum + (libraryById.get(id)?.sizeBytes ?? 0), 0);
  if (total > RECORD_EMAIL_MAX_BYTES) return "הקבצים גדולים מדי יחד. אפשר לצרף עד 10MB לאימייל אחד.";
  return null;
}

export type EmailPreview = { subject: string | null; body: string; unfilled: string[]; marketing: boolean };

/**
 * The email as the customer will get it: a marketing template inside the envelope the system adds (MSG-02, owner (88)),
 * then the record's values. A field the dialog has no value for stays as it is (the sender fills it).
 */
export function emailPreview(
  template: Pick<CardTemplate, "messageType" | "subject" | "body" | "locale">,
  values: MergeValues,
  customerLanguage: TemplateLanguage = "he",
  // EML-06: the sending person's own signature (emailSignatureText), after the template's text and before the envelope
  signature: string | null = null,
): EmailPreview {
  // HEB-07: an English template is filled with the values in English, as the composer does (app.message_values_english)
  values = previewValues(values, template.locale);
  // HEB-07 (679) א, (684) ב: shown inside the envelope in the CUSTOMER's language, as it goes out (the composer's rule)
  const envelope = marketingEnvelope({
    channel: "email",
    messageType: template.messageType,
    subject: template.subject,
    body: bodyWithSignatureMark(template.body, signature),
    locale: customerLanguage,
  });
  const subject = envelope.subject ? fillMessage(envelope.subject, values) : null;
  const filled = fillMessage(envelope.body, values);
  // the fields are judged without the signature (it is never filled: a brace the person typed stays as typed)
  const unfilled = unfilledMergeFields(`${subject ?? ""}\n${filled}`);
  const body = filled.replace(SIGNATURE_MARK, signature ?? "");
  return { subject, body, unfilled, marketing: template.messageType === "marketing" };
}

export type QueuedEmail = {
  jobId: string;
  createdAt: string;
  templateName: string | null;
  senderId: string | null;
  files: number;
  // EML-06: 'scheduled' = waits for the time its sender chose (scheduledAt)
  state: "scheduled" | "waiting" | "sent" | "not_sent";
  reason: "consent" | "paused" | "unfilled" | "cancelled" | "sender_gone" | "signature_too_long" | "other" | null;
  scheduledAt: string | null;
  // whether the caller may still cancel it (its sender, or an owner or admin, while it waits)
  cancellable: boolean;
  // EML-06, owner (782) א: open and click counts (0 while the business does not count them) and their last times
  opens: number;
  lastOpenedAt: string | null;
  clicks: number;
  lastClickedAt: string | null;
};

const STATES = new Set(["scheduled", "waiting", "sent", "not_sent"]);
const REASONS = new Set(["consent", "paused", "unfilled", "cancelled", "sender_gone", "signature_too_long", "other"]);

const count = (value: unknown): number => (typeof value === "number" && Number.isInteger(value) && value > 0 ? value : 0);
const time = (value: unknown): string | null => (typeof value === "string" && !Number.isNaN(Date.parse(value)) ? value : null);

/** Parses public.record_email_queue's answer; a malformed row is left out. */
export function queuedEmails(data: unknown): QueuedEmail[] {
  if (!Array.isArray(data)) return [];
  return data.flatMap((row): QueuedEmail[] => {
    if (!row || typeof row !== "object") return [];
    const r = row as Record<string, unknown>;
    if (typeof r.job_id !== "string" || typeof r.created_at !== "string" || typeof r.state !== "string" || !STATES.has(r.state)) return [];
    return [
      {
        jobId: r.job_id,
        createdAt: r.created_at,
        templateName: typeof r.template_name === "string" ? r.template_name : null,
        senderId: typeof r.sender_id === "string" ? r.sender_id : null,
        files: typeof r.files === "number" ? r.files : 0,
        state: r.state as QueuedEmail["state"],
        reason: typeof r.reason === "string" && REASONS.has(r.reason) ? (r.reason as QueuedEmail["reason"]) : null,
        scheduledAt: typeof r.scheduled_at === "string" && !Number.isNaN(Date.parse(r.scheduled_at)) ? r.scheduled_at : null,
        cancellable: r.cancellable === true,
        opens: count(r.opens),
        lastOpenedAt: time(r.last_opened_at),
        clicks: count(r.clicks),
        lastClickedAt: time(r.last_clicked_at),
      },
    ];
  });
}

/** One line per queued email: waiting (no provider yet, or paused), sent, or not sent and why in plain words. */
export function queuedEmailStateText(email: Pick<QueuedEmail, "state" | "reason">): string {
  // EML-06: the time itself is shown beside it (scheduledAtText)
  if (email.state === "scheduled") return "מתוזמן";
  if (email.state === "waiting") return "ממתין לשליחה";
  if (email.state === "sent") return "נשלח";
  if (email.reason === "consent") return "לא נשלח: אין הסכמה לקבל הודעות שיווקיות באימייל, או שהכתובת חסומה";
  if (email.reason === "paused") return "לא נשלח: השליחה ללקוחות הייתה עצורה יותר מיממה";
  // EML-02 (15 November 2026): the composer refused it, a field of the template had no value (record_email_queue, 021279)
  if (email.reason === "unfilled") return UNFILLED_FIELD_TEXT;
  if (email.reason === "cancelled") return "בוטל לפני השליחה";
  if (email.reason === "sender_gone") return "לא נשלח: מי שתזמן את האימייל כבר לא פעיל בעסק";
  if (email.reason === "signature_too_long") return "לא נשלח: החתימה שלכם ארוכה מדי לאימייל הזה. קצרו אותה בעמוד החשבון";
  return "לא נשלח";
}

/** = the card's line for a message the composer refused for a field without a value. */
export const UNFILLED_FIELD_TEXT = "לא נשלח: בתבנית יש שדה בלי ערך";

/** EML-02 (15 November 2026): where the person sees whether it went (it may still be refused when its turn comes). */
export const QUEUED_RESULT_WHERE = "התוצאה תופיע ברשימת ההודעות שנשלחו מהכרטיס ובציר הזמן של הרשומה.";

/**
 * Owner (783) א: where a customer's reply goes. While the deployment takes inbound email the Reply-To is the system's own
 * address, so the reply is kept on the record and forwarded to the person's mailbox; without it (owner (8) ב) the Reply-To
 * is still the person's own address.
 */
export function replyPathText(repliesToSystem: boolean): string {
  return repliesToSystem
    ? "כשהלקוח עונה, התשובה חוזרת למערכת, נשמרת ברשומה ומועברת גם לאימייל שלכם."
    : "כשהלקוח עונה, התשובה מגיעה לאימייל שלכם.";
}

/** EML-06: what the dialog says after a scheduled email was queued (`when` = scheduledAtText's line). */
export function scheduledMessage(when: string, repliesToSystem = false): string {
  return `האימייל ${when.replace(/^מתוזמן/, "תוזמן")}. עד אז אפשר לבטל אותו ברשימת האימיילים שנשלחו מהכרטיס. אם המועד מחוץ לשעות השליחה של העסק, הוא יישלח כשהן ייפתחו. ${replyPathText(repliesToSystem)}`;
}

/** What the dialog says after the email was queued. */
export function queuedMessage(paused: boolean, repliesToSystem = false): string {
  return paused
    ? `האימייל נכנס לתור השליחה. השליחה ללקוחות עצורה כרגע, והוא יישלח כשהיא תחודש. ${QUEUED_RESULT_WHERE}`
    : `האימייל נכנס לתור השליחה. ${replyPathText(repliesToSystem)} ${QUEUED_RESULT_WHERE}`;
}

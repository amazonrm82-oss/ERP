import { messagePurpose, type MessageChannel, type MessageType } from "@/features/messaging/providers/types";

// MSG-02 (owner 3 November 2026, answer (88)): what the SYSTEM adds to every marketing message, whatever the template
// says, so a business cannot remove it: the word "פרסומת" in front (the subject of an email; the text itself on a channel
// without a subject), the sender line (name, phone, address) and the unsubscribe line. Pure, so every future sender
// (AUT-08, campaigns, the provider adapters) calls the same function before filling the merge fields; the settings
// page's preview uses it now. A service message is returned unchanged; every other type (review_request included,
// owner (321) א) gets the envelope. DRAFT wording until the lawyer approves it.
//
// Doubling: a template may already hold these parts. "פרסומת" is not put in front twice when the subject (or the text)
// already starts with it; the sender line is not added when the body already holds that exact line; the unsubscribe line
// is not added when the body already holds {קישור הסרה} (the link is what matters, wherever the business put it). So a
// business may write them itself but can never end up without them.

export const MARKETING_PREFIX = "פרסומת: ";
export const MARKETING_SENDER_LINE = "{שם העסק} · {טלפון העסק} · {כתובת העסק}";
export const MARKETING_UNSUBSCRIBE_TOKEN = "{קישור הסרה}";
export const MARKETING_UNSUBSCRIBE_LINE = `להסרה מרשימת התפוצה: ${MARKETING_UNSUBSCRIBE_TOKEN}`;

// HEB-07 (owner (533) ב, (684) ב): a message to a customer who prefers English gets the same parts in English (DRAFT
// wording), whatever the template's language; anyone else gets the Hebrew parts, also with an English template. The prefix keeps the
// word the law requires, "פרסומת | Advertisement: " (until the owner answers question 668). Only a text that already starts
// with "פרסומת" counts as marked; one that starts with "advertisement" (any letter case) gets "פרסומת | " in front, never a
// second "Advertisement". The sender line is the same merge fields. The Hebrew parts never change.
// Mirrored by app.email_marketing_subject_en / _body_en and app.sms_marketing_envelope_en (shared fixture
// tests/unit/fixtures/marketing-envelope.json).
export const MARKETING_PREFIX_EN = "פרסומת | Advertisement: ";
export const MARKETING_UNSUBSCRIBE_LINE_EN = `To unsubscribe: ${MARKETING_UNSUBSCRIBE_TOKEN}`;

export type EnvelopeInput = {
  channel: MessageChannel;
  messageType: MessageType;
  subject: string | null;
  body: string;
  /** The CUSTOMER's language (owner (684) ב: the envelope follows the customer, not the template); only "en" changes the wording. */
  locale?: string | null;
};
export type EnvelopeOutput = { subject: string | null; body: string };

const PREFIX_WORD = MARKETING_PREFIX.trim().replace(/:$/, "");

const PREFIX_WORD_EN = "advertisement";

function withPrefix(text: string, english: boolean): string {
  const trimmed = text.trimStart();
  if (english) {
    if (trimmed.startsWith(PREFIX_WORD)) return text;
    if (trimmed.slice(0, PREFIX_WORD_EN.length).toLowerCase() === PREFIX_WORD_EN) return `${PREFIX_WORD} | ${trimmed}`;
    return `${MARKETING_PREFIX_EN}${trimmed}`;
  }
  return trimmed.startsWith(PREFIX_WORD) ? text : `${MARKETING_PREFIX}${trimmed}`;
}

/** The message as it must go out: unchanged for a service type; for marketing, with the parts the system adds. */
export function marketingEnvelope(message: EnvelopeInput): EnvelopeOutput {
  // owner (321) א: every type that is not a service type is marketing (review_request too), as app.sms_job_compose
  if (messagePurpose(message.messageType) === "service") return { subject: message.subject, body: message.body };
  const hasSubject = message.channel === "email";
  const english = message.locale === "en";
  const subject = hasSubject ? withPrefix(message.subject ?? "", english) : message.subject;
  let body = hasSubject ? message.body : withPrefix(message.body, english);
  const tail: string[] = [];
  if (!body.split("\n").some((line) => line.trim() === MARKETING_SENDER_LINE)) tail.push(MARKETING_SENDER_LINE);
  if (!body.includes(MARKETING_UNSUBSCRIBE_TOKEN)) tail.push(english ? MARKETING_UNSUBSCRIBE_LINE_EN : MARKETING_UNSUBSCRIBE_LINE);
  if (tail.length > 0) body = `${body.trimEnd()}\n\n${tail.join("\n")}`;
  return { subject, body };
}

/** The business's address as one line ("רחוב 1, עיר"), or null. */
export function businessAddressLine(details: { addressLine: string | null; city: string | null }): string | null {
  const parts = [details.addressLine, details.city].map((part) => part?.trim()).filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(", ") : null;
}

import { CONTACT_LOCALE_LABELS, CONTACT_LOCALES, type ContactLocale } from "@/features/contacts/preferences";
import { MESSAGE_CHANNELS, MESSAGE_TYPES, SERVICE_MESSAGE_TYPES, type MessageChannel, type MessageType } from "@/features/messaging/providers/types";

// MSG-02 (owner 3 November 2026, answers (68) א and (73) א): shared message templates, every plan, no plan key, 50 per
// business. A template's type comes from the closed list of message types (MESSAGE_TYPES = app.message_types()); the
// service types are a closed list too (SERVICE_MESSAGE_TYPES), never a switch the business sets. Nothing sends from a
// template yet: AUT-08 and the sending modules will.

export const MESSAGE_TEMPLATES_PER_ORG = 50;
export const MESSAGE_TEMPLATE_NAME_MAX = 80;
export const MESSAGE_TEMPLATE_SUBJECT_MAX = 150;
export const MESSAGE_TEMPLATE_BODY_MAX = 2000;

export const TEMPLATE_CHANNELS = MESSAGE_CHANNELS;
export const TEMPLATE_CHANNEL_LABELS: Record<MessageChannel, string> = {
  email: "אימייל",
  sms: "SMS",
  whatsapp: "WhatsApp",
};

export const MESSAGE_TYPE_LABELS: Record<MessageType, string> = {
  meeting_reminder: "תזכורת לפגישה",
  requested_document: "מסמך שהלקוח ביקש",
  collection: "גבייה",
  verification_code: "קוד אימות",
  punch_card_notice: "כרטיסייה",
  instant_reply: "מענה מיידי לפנייה",
  consent_confirm: "אישור הרשמה לדיוור",
  booking_deposit: "תזכורת על מקדמה לתור",
  review_request: "בקשת ביקורת",
  nps_survey: "סקר המלצה",
  ticket_survey: "סקר שביעות רצון מפנייה",
  marketing: "שיווק",
};

export const TEMPLATE_LOCALES = CONTACT_LOCALES;
export const TEMPLATE_LOCALE_LABELS = CONTACT_LOCALE_LABELS;
export type TemplateLocale = ContactLocale;

export function isServiceType(type: MessageType): boolean {
  return (SERVICE_MESSAGE_TYPES as readonly string[]).includes(type);
}

/** "שירות" or "שיווק", for the list. */
export function purposeLabel(type: MessageType): string {
  return isServiceType(type) ? "הודעת שירות" : "הודעה שיווקית";
}

/** The type picker's options: the service types first, then marketing. */
export const MESSAGE_TYPE_OPTIONS: ReadonlyArray<{
  value: MessageType;
  label: string;
}> = MESSAGE_TYPES.map((type) => ({
  value: type,
  label: `${MESSAGE_TYPE_LABELS[type]} (${isServiceType(type) ? "שירות" : "שיווק"})`,
}));

// GSM-7 basic characters (with the space and line break); anything else makes an SMS a Unicode one (70 per message)
const GSM_BASIC = new Set(
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà",
);

/** How long one SMS may be for this text: 160 in plain Latin characters, 70 once any other character (Hebrew) is in it. */
export function smsLimit(text: string): 70 | 160 {
  for (const char of text) {
    if (!GSM_BASIC.has(char)) return 70;
  }
  return 160;
}

/** A warning for an SMS longer than one message; null when it fits (no hard limit, owner's brief). */
export function smsLengthWarning(text: string): string | null {
  const length = [...text].length;
  const limit = smsLimit(text);
  if (length <= limit) return null;
  const perPart = limit === 70 ? 67 : 153;
  const parts = Math.ceil(length / perPart);
  return `ההודעה ארוכה מ-${limit} תווים (${length.toLocaleString("he-IL")}), ולכן תישלח כ-${parts} הודעות SMS מחוברות. אחרי מילוי השדות היא עשויה להיות ארוכה יותר.`;
}

// Owner 3 November 2026, answer (89) א: a quote email ("הצעת מחיר", type requested_document) is a SERVICE message only on
// these conditions, which every future quote sender must hold (nothing sends yet):
// * it is sent from the quote's own screen, or by an automation on the quote's deal;
// * only to the customer address on that quote (the quote's contact), one recipient;
// * never to a group or a segment (a campaign of quotes is marketing, and needs consent);
// * the blocklist and a privacy erasure stop it (app.consent_service_blocked through job_message_may_send), like every
//   service message; an ordinary opt-out does not.
// The service template rule (owner (90) ג, service-rule.ts) holds for it as for every service template.
export const QUOTE_SERVICE_CONDITIONS = {
  origins: ["quote_screen", "deal_automation"],
  recipient: "quote_customer",
  groupSend: false,
} as const;

// Every business starts with these and renames, changes or deletes them freely. The database seeds them
// (app.seed_message_templates); tests/unit/message-templates.test.ts keeps the two equal.
// Owner 3 November 2026, answer (88). DRAFT wording until the lawyer approves it (the settings page says "טיוטה").
// The quote email has no "אם יש שאלות, אפשר לענות למייל הזה." line: it may be added once an email reply-to equal to the
// business's email exists (no email provider or reply-to setting yet). The marketing update holds only its greeting and
// content; "פרסומת", the sender line and the unsubscribe line come from marketingEnvelope() (envelope.ts).
export const DEFAULT_MESSAGE_TEMPLATES: ReadonlyArray<{
  name: string;
  channel: MessageChannel;
  messageType: MessageType;
  subject: string | null;
  body: string;
}> = [
  {
    name: "תזכורת לפגישה",
    channel: "sms",
    messageType: "meeting_reminder",
    subject: null,
    body: "שלום {שם פרטי}, תזכורת לפגישה ב-{תאריך} בשעה {שעה}. לשינוי או ביטול: {טלפון העסק}. {שם העסק}",
  },
  {
    name: "הצעת מחיר",
    channel: "email",
    messageType: "requested_document",
    subject: "הצעת המחיר מ{שם העסק}",
    body: "שלום {שם פרטי},\n\nהצעת המחיר מחכה כאן: {קישור להצעה}\nההצעה בתוקף עד {תוקף}.\n\n{שם הנציג}, {שם העסק}",
  },
  {
    name: "תזכורת לתשלום",
    channel: "sms",
    messageType: "collection",
    subject: null,
    body: "שלום {שם פרטי}, תזכורת: {מסמך} על סך {סכום}, מועד התשלום {מועד תשלום}. אם כבר שילמתם, תודה. {שם העסק}",
  },
  {
    name: "עדכון ללקוחות",
    channel: "email",
    messageType: "marketing",
    subject: "פרסומת: חדש ב{שם העסק}",
    body: "שלום {שם פרטי}, {תוכן העדכון}",
  },
];

// PKG-03 (owner 4 November 2026, answer (128) א): the two punch card notices the alert job sends from (server-only mark
// notice_kind), seeded by app.seed_punch_card_message_templates; tests/unit/message-templates.test.ts keeps the two equal.
// DRAFT wording until the lawyer edits it. The owner's one text "נשארו {כניסות} כניסות / התוקף עד {תאריך}" is split at the
// "/": a card with few entries and no expiry has no date to fill.
export const DEFAULT_PUNCH_CARD_TEMPLATES: ReadonlyArray<{
  name: string;
  channel: MessageChannel;
  messageType: MessageType;
  subject: null;
  body: string;
  noticeKind: "punch_card_low" | "punch_card_expiry";
}> = [
  {
    name: "כרטיסייה: נשארו מעט כניסות",
    channel: "sms",
    messageType: "punch_card_notice",
    subject: null,
    // owner (138) ב: {כניסות} is the whole phrase, "נשארה כניסה אחת" / "נשארו 3 כניסות" (punchEntriesText)
    body: "שלום {שם פרטי}, בכרטיסייה {שם הכרטיסייה} {כניסות}. לפרטים: {טלפון העסק}. {שם העסק}",
    noticeKind: "punch_card_low",
  },
  {
    name: "כרטיסייה: התוקף מתקרב",
    channel: "sms",
    messageType: "punch_card_notice",
    subject: null,
    body: "שלום {שם פרטי}, בכרטיסייה {שם הכרטיסייה} התוקף עד {תאריך}. לפרטים: {טלפון העסק}. {שם העסק}",
    noticeKind: "punch_card_expiry",
  },
];

// CAL-12 (owner 9 November 2026, answer (182)): the meeting messages to the customer, SMS and email of each (server-only
// mark notice_kind), seeded by app.seed_meeting_customer_templates with the wording version below;
// tests/unit/meeting-customer-messages.test.ts keeps the two equal. DRAFT wording until the lawyer edits it. "{, ב-{מיקום}}"
// is an optional part (fillOptionalParts): shown only when the meeting has a location.
export const MEETING_MESSAGE_WORDING_VERSION = "meeting-draft-1";

export type MeetingNoticeKind = "meeting_confirm" | "meeting_moved" | "meeting_day" | "meeting_hour";

const CONFIRM_BODY = "שלום {שם פרטי}, נקבעה לך פגישה עם {שם העסק} ב-{תאריך} בשעה {שעה}{, ב-{מיקום}}. לאישור, ביטול או שינוי: {קישור}. {שם העסק}, {טלפון העסק}";
const DAY_BODY = "תזכורת: מחר, {תאריך} בשעה {שעה}, פגישה עם {שם העסק}{ ב-{מיקום}}. לאישור, ביטול או שינוי: {קישור}. {שם העסק}, {טלפון העסק}";
const HOUR_BODY = "הפגישה שלך עם {שם העסק} מתחילה בשעה {שעה}{, ב-{מיקום}}. {שם העסק}, {טלפון העסק}";
const MOVED_BODY = "הפגישה שלך עם {שם העסק} עברה ל-{תאריך} בשעה {שעה}{, ב-{מיקום}}. לאישור, ביטול או שינוי: {קישור}. {שם העסק}, {טלפון העסק}";

export const DEFAULT_MEETING_CUSTOMER_TEMPLATES: ReadonlyArray<{
  name: string;
  channel: MessageChannel;
  messageType: MessageType;
  subject: string | null;
  body: string;
  noticeKind: MeetingNoticeKind;
}> = [
  { name: "פגישה: אישור (SMS)", channel: "sms", messageType: "meeting_reminder", subject: null, body: CONFIRM_BODY, noticeKind: "meeting_confirm" },
  { name: "פגישה: אישור (אימייל)", channel: "email", messageType: "meeting_reminder", subject: "נקבעה לך פגישה עם {שם העסק}", body: CONFIRM_BODY, noticeKind: "meeting_confirm" },
  { name: "פגישה: תזכורת יום לפני (SMS)", channel: "sms", messageType: "meeting_reminder", subject: null, body: DAY_BODY, noticeKind: "meeting_day" },
  {
    name: "פגישה: תזכורת יום לפני (אימייל)",
    channel: "email",
    messageType: "meeting_reminder",
    subject: "תזכורת: פגישה מחר עם {שם העסק}",
    body: DAY_BODY,
    noticeKind: "meeting_day",
  },
  { name: "פגישה: תזכורת שעה לפני (SMS)", channel: "sms", messageType: "meeting_reminder", subject: null, body: HOUR_BODY, noticeKind: "meeting_hour" },
  {
    name: "פגישה: תזכורת שעה לפני (אימייל)",
    channel: "email",
    messageType: "meeting_reminder",
    subject: "הפגישה שלך עם {שם העסק} מתחילה בשעה {שעה}",
    body: HOUR_BODY,
    noticeKind: "meeting_hour",
  },
  { name: "פגישה: מועד חדש (SMS)", channel: "sms", messageType: "meeting_reminder", subject: null, body: MOVED_BODY, noticeKind: "meeting_moved" },
  {
    name: "פגישה: מועד חדש (אימייל)",
    channel: "email",
    messageType: "meeting_reminder",
    subject: "הפגישה שלך עם {שם העסק} עברה למועד חדש",
    body: MOVED_BODY,
    noticeKind: "meeting_moved",
  },
];

// SGN-03 (owner 11 November 2026, answer (249) א): the customer's one reminder before a document's last day, SMS and email
// (server-only mark notice_kind 'signature_reminder'), seeded by app.seed_signature_reminder_templates with the wording
// version below; tests/unit/signature-status-reminders.test.ts keeps the two equal. DRAFT wording until the lawyer edits it.
export const SIGNATURE_REMINDER_WORDING_VERSION = "signature-draft-1";

const SIGNATURE_REMINDER_BODY = 'שלום {שם פרטי}, המסמך "{שם המסמך}" מ-{שם העסק} ממתין לחתימתך עד {תאריך}: {קישור}. {שם העסק}, {טלפון העסק}';

export const DEFAULT_SIGNATURE_REMINDER_TEMPLATES: ReadonlyArray<{
  name: string;
  channel: MessageChannel;
  messageType: MessageType;
  subject: string | null;
  body: string;
  noticeKind: "signature_reminder";
}> = [
  { name: "מסמך לחתימה: תזכורת (SMS)", channel: "sms", messageType: "requested_document", subject: null, body: SIGNATURE_REMINDER_BODY, noticeKind: "signature_reminder" },
  {
    name: "מסמך לחתימה: תזכורת (אימייל)",
    channel: "email",
    messageType: "requested_document",
    subject: "מסמך מ-{שם העסק} ממתין לחתימתך",
    body: SIGNATURE_REMINDER_BODY,
    noticeKind: "signature_reminder",
  },
];

// SPD-04 (owner (80) א, 3 November 2026): the instant reply to a web form inquiry, SMS and email, in working hours and
// outside them (server-only mark notice_kind), seeded by app.seed_instant_reply_templates with the wording version below
// when a form's switch is first turned on; tests/unit/instant-reply.test.ts keeps the two equal. DRAFT wording until the
// lawyer edits it. {שעה} is the return time in the business's zone; outside working hours "ביום העבודה הבא עד {שעה}" (owner
// (261) א). Owner (282) ב: a person edits or switches off the marked templates, never deletes them (hint
// message_template:instant_reply_delete); saving one that holds an offer or an external link is refused.
export const INSTANT_REPLY_WORDING_VERSION = "instant-reply-draft-1";

export type InstantReplyNoticeKind = "instant_reply_open" | "instant_reply_closed";

const INSTANT_OPEN_BODY = "שלום {שם פרטי}, קיבלנו את הפנייה שלך ל-{שם העסק}. נחזור אליך עד השעה {שעה}. {שם העסק}, {טלפון העסק}";
const INSTANT_CLOSED_BODY = "שלום {שם פרטי}, קיבלנו את הפנייה שלך ל-{שם העסק}. נחזור אליך ביום העבודה הבא עד {שעה}. {שם העסק}, {טלפון העסק}";
const INSTANT_SUBJECT = "קיבלנו את הפנייה שלך ל-{שם העסק}";

export const DEFAULT_INSTANT_REPLY_TEMPLATES: ReadonlyArray<{
  name: string;
  channel: MessageChannel;
  messageType: MessageType;
  subject: string | null;
  body: string;
  noticeKind: InstantReplyNoticeKind;
}> = [
  { name: "מענה מיידי: בשעות הפעילות (SMS)", channel: "sms", messageType: "instant_reply", subject: null, body: INSTANT_OPEN_BODY, noticeKind: "instant_reply_open" },
  { name: "מענה מיידי: מחוץ לשעות הפעילות (SMS)", channel: "sms", messageType: "instant_reply", subject: null, body: INSTANT_CLOSED_BODY, noticeKind: "instant_reply_closed" },
  { name: "מענה מיידי: בשעות הפעילות (אימייל)", channel: "email", messageType: "instant_reply", subject: INSTANT_SUBJECT, body: INSTANT_OPEN_BODY, noticeKind: "instant_reply_open" },
  {
    name: "מענה מיידי: מחוץ לשעות הפעילות (אימייל)",
    channel: "email",
    messageType: "instant_reply",
    subject: INSTANT_SUBJECT,
    body: INSTANT_CLOSED_BODY,
    noticeKind: "instant_reply_closed",
  },
];

/** SPD-04: a template the system sends as an instant reply; it is edited or switched off, never deleted (owner (282) ב). */
export function isInstantReplyNoticeTemplate(noticeKind: string | null | undefined): boolean {
  return noticeKind === "instant_reply_open" || noticeKind === "instant_reply_closed";
}

// COL-07 (owner's answers (255)-(258)): the collection reminder to the customer, SMS and email (server-only mark notice_kind
// 'collection_reminder'), seeded by app.seed_collection_reminder_templates with the wording version below the first time a
// business with the switch on reaches a stage; tests/unit/collection-customer-reminders.test.ts keeps the two equal. DRAFT
// wording until the lawyer edits it. Only the collection type's own fields (no link); {סכום} is the balance the sender reads
// when it sends.
export const COLLECTION_CUSTOMER_WORDING_VERSION = "collection-draft-1";

const COLLECTION_CUSTOMER_BODY =
  "שלום {שם פרטי}, תזכורת מ-{שם העסק}: {מסמך} על סך {סכום}, מועד התשלום {מועד תשלום}. אם כבר שילמתם, תודה. לפרטים: {טלפון העסק}";

export const DEFAULT_COLLECTION_CUSTOMER_TEMPLATES: ReadonlyArray<{
  name: string;
  channel: MessageChannel;
  messageType: MessageType;
  subject: string | null;
  body: string;
  noticeKind: "collection_reminder";
}> = [
  { name: "גבייה: תזכורת ללקוח (SMS)", channel: "sms", messageType: "collection", subject: null, body: COLLECTION_CUSTOMER_BODY, noticeKind: "collection_reminder" },
  {
    name: "גבייה: תזכורת ללקוח (אימייל)",
    channel: "email",
    messageType: "collection",
    subject: "תזכורת לתשלום מ-{שם העסק}",
    body: COLLECTION_CUSTOMER_BODY,
    noticeKind: "collection_reminder",
  },
];

// SUB-08, owner (789) ב "כהודעת שירות": after the first failure of an automatic recurring charge, the customer gets one service
// message (type collection, server-only mark notice_kind 'recurring_card_update') with the clearing provider's page to update
// the card; seeded by app.seed_recurring_card_update_templates with the wording version below the first time one is needed
// (migration _recurring_card_update_notice.sql; tests/unit/recurring-card-update.test.ts and db test 494 keep them equal).
// DRAFT wording until the lawyer edits it. {קישור לעדכון כרטיס} is allowed only on this mark and is filled only from the
// provider's stored page.
export const RECURRING_CARD_UPDATE_WORDING_VERSION = "card-update-draft-1";

// review 1: the SMS stays short (no amount or phone), so the filled text keeps under the 300-character service cap
const RECURRING_CARD_UPDATE_SMS_BODY = "שלום {שם פרטי}, התשלום ל-{שם העסק} לא עבר בכרטיס השמור. לעדכון הכרטיס: {קישור לעדכון כרטיס}";
const RECURRING_CARD_UPDATE_EMAIL_BODY =
  "שלום {שם פרטי}, החיוב של {סכום} ל-{שם העסק} לא עבר בכרטיס השמור. לפרטים: {טלפון העסק}. לעדכון אמצעי התשלום בדף המאובטח של ספק הסליקה: {קישור לעדכון כרטיס}";

export const DEFAULT_RECURRING_CARD_UPDATE_TEMPLATES: ReadonlyArray<{
  name: string;
  channel: MessageChannel;
  messageType: MessageType;
  subject: string | null;
  body: string;
  noticeKind: "recurring_card_update";
}> = [
  { name: "עדכון כרטיס אחרי חיוב שנכשל (SMS)", channel: "sms", messageType: "collection", subject: null, body: RECURRING_CARD_UPDATE_SMS_BODY, noticeKind: "recurring_card_update" },
  {
    name: "עדכון כרטיס אחרי חיוב שנכשל (אימייל)",
    channel: "email",
    messageType: "collection",
    subject: "עדכון אמצעי התשלום ל-{שם העסק}",
    body: RECURRING_CARD_UPDATE_EMAIL_BODY,
    noticeKind: "recurring_card_update",
  },
];

// CAP-07 double opt-in (owner's answer (3) א, migration _double_opt_in.sql): a public-form tick on an address that had opted out
// waits for the person's confirmation; one SERVICE message (its own type consent_confirm, owner (888) ב, server-only mark
// notice_kind 'consent_confirmation'; constraint message_templates_consent_confirm_mark ties the two) carries the link to the preferences page where they confirm it. Seeded by
// app.seed_consent_confirmation_templates with the wording version below the first time one is needed (unit test
// double-opt-in and db test 547 keep them equal). DRAFT wording until the lawyer edits it. {קישור לאישור} is a field of that
// type only and is filled only by the composer; a business never creates or converts a template to the type.
export const CONSENT_CONFIRMATION_WORDING_VERSION = "confirm-draft-1";

// review: no first name and few fixed words, so a 120-character business name plus the link stays under the 300 cap
const CONSENT_CONFIRMATION_SMS_BODY = "{שם העסק}: ביקשתם לקבל מאיתנו עדכונים. לאישור: {קישור לאישור}";
const CONSENT_CONFIRMATION_EMAIL_BODY =
  "שלום {שם פרטי},\n\nסימנתם בטופס של {שם העסק} שתרצו לקבל מאיתנו עדכונים ופרסומות. כדי לאשר, פתחו את הקישור וסמנו את האישור: {קישור לאישור}\n\nאם לא ביקשתם, אפשר להתעלם מההודעה: לא נשלח אליכם הודעות שיווקיות.\n\n{שם העסק}";

export const DEFAULT_CONSENT_CONFIRMATION_TEMPLATES: ReadonlyArray<{
  name: string;
  channel: MessageChannel;
  messageType: "consent_confirm";
  subject: string | null;
  body: string;
  noticeKind: "consent_confirmation";
}> = [
  { name: "אישור הרשמה לדיוור (SMS)", channel: "sms", messageType: "consent_confirm", subject: null, body: CONSENT_CONFIRMATION_SMS_BODY, noticeKind: "consent_confirmation" },
  {
    name: "אישור הרשמה לדיוור (אימייל)",
    channel: "email",
    messageType: "consent_confirm",
    subject: "אישור קבלת עדכונים מ-{שם העסק}",
    body: CONSENT_CONFIRMATION_EMAIL_BODY,
    noticeKind: "consent_confirmation",
  },
];

// CAL-16 (owner's answer (960) ב, migration _booking_deposit_cancel.sql): a booking whose deposit is not paid is cancelled after
// the booking page's hours; an hour before, one SERVICE message (its own type booking_deposit, server-only mark notice_kind
// 'deposit_reminder'; constraint message_templates_booking_deposit_mark ties the two) carries the provider's payment page.
// Seeded by app.seed_booking_deposit_templates with the wording version below the first time one is needed (unit test
// booking-deposit-cancel and db test 586 keep them equal). DRAFT wording until the lawyer edits it.
export const BOOKING_DEPOSIT_WORDING_VERSION = "deposit-draft-1";

const BOOKING_DEPOSIT_SMS_BODY = "{שם העסק}: התור ב-{תאריך} בשעה {שעה} מחכה למקדמה של {סכום}. בלי תשלום בשעה הקרובה התור יבוטל. לתשלום: {קישור לתשלום}";
const BOOKING_DEPOSIT_EMAIL_BODY =
  "שלום {שם פרטי},\n\nהתור שלכם אצל {שם העסק} ב-{תאריך} בשעה {שעה} מחכה לתשלום המקדמה, {סכום}. אם המקדמה לא תשולם בשעה הקרובה, התור יבוטל והזמן יתפנה.\n\nלתשלום בדף המאובטח של ספק הסליקה: {קישור לתשלום}\n\n{לשאלות - {טלפון העסק}}\n\n{שם העסק}";

export const DEFAULT_BOOKING_DEPOSIT_TEMPLATES: ReadonlyArray<{
  name: string;
  channel: MessageChannel;
  messageType: "booking_deposit";
  subject: string | null;
  body: string;
  noticeKind: "deposit_reminder";
}> = [
  { name: "מקדמה שלא שולמה: תזכורת (SMS)", channel: "sms", messageType: "booking_deposit", subject: null, body: BOOKING_DEPOSIT_SMS_BODY, noticeKind: "deposit_reminder" },
  {
    name: "מקדמה שלא שולמה: תזכורת (אימייל)",
    channel: "email",
    messageType: "booking_deposit",
    subject: "התור שלכם אצל {שם העסק} מחכה למקדמה",
    body: BOOKING_DEPOSIT_EMAIL_BODY,
    noticeKind: "deposit_reminder",
  },
];

// RET-02 (owner (273); the spec's note on Google's review policy): the request for a Google review after a won deal or a
// held meeting, SMS and email (server-only mark notice_kind 'review_request'; a template of the type is always the system's),
// seeded by app.seed_review_request_templates with the wording version below when requests are first switched on;
// tests/unit/review-requests.test.ts keeps the two equal. DRAFT wording until the lawyer edits it. A MARKETING message (the
// envelope adds "פרסומת", the sender and the unsubscribe line), held to its own closed field list; the same text for every
// customer, never chosen by how satisfied they are.
export const REVIEW_REQUEST_WORDING_VERSION = "review-draft-1";

const REVIEW_REQUEST_SMS_BODY = "שלום {שם פרטי}, תודה שבחרתם ב-{שם העסק}. נשמח מאוד אם תקדישו דקה לכתוב לנו ביקורת: {קישור לביקורת}";
const REVIEW_REQUEST_EMAIL_BODY =
  "שלום {שם פרטי}, תודה שבחרתם ב-{שם העסק}. נשמח מאוד אם תקדישו דקה לכתוב לנו ביקורת: {קישור לביקורת}. לשאלות: {טלפון העסק}";

export const DEFAULT_REVIEW_REQUEST_TEMPLATES: ReadonlyArray<{
  name: string;
  channel: MessageChannel;
  messageType: MessageType;
  subject: string | null;
  body: string;
  noticeKind: "review_request";
}> = [
  { name: "בקשת ביקורת (SMS)", channel: "sms", messageType: "review_request", subject: null, body: REVIEW_REQUEST_SMS_BODY, noticeKind: "review_request" },
  {
    name: "בקשת ביקורת (אימייל)",
    channel: "email",
    messageType: "review_request",
    subject: "נשמח לשמוע מכם, {שם העסק}",
    body: REVIEW_REQUEST_EMAIL_BODY,
    noticeKind: "review_request",
  },
];

// RET-03 follow-up (owner's answers (923) א, (977) א, migration _nps_survey_page.sql): the recommendation survey a person sends
// from the contact card, a MARKETING message (its own type nps_survey, server-only mark notice_kind 'nps_survey'; constraint
// message_templates_nps_survey_mark ties the two) carrying the link to the customer's answer page. Seeded by
// app.seed_nps_survey_templates with the wording version below the first time a survey is sent (unit test nps-survey and db
// test 591 keep them equal). DRAFT wording until the lawyer edits it.
export const NPS_SURVEY_WORDING_VERSION = "nps-draft-1";

const NPS_SURVEY_SMS_BODY = "שלום {שם פרטי}, כמה סביר שתמליצו על {שם העסק} לחבר? נשמח לדירוג קצר מ-0 עד 10: {קישור לסקר}";
const NPS_SURVEY_EMAIL_BODY =
  "שלום {שם פרטי}, כמה סביר שתמליצו על {שם העסק} לחבר או לקולגה? נשמח אם תקדישו חצי דקה לדירוג מ-0 עד 10, ואם תרצו, תוסיפו כמה מילים: {קישור לסקר}. לשאלות: {טלפון העסק}";

export const DEFAULT_NPS_SURVEY_TEMPLATES: ReadonlyArray<{
  name: string;
  channel: MessageChannel;
  messageType: "nps_survey";
  subject: string | null;
  body: string;
  noticeKind: "nps_survey";
}> = [
  { name: "סקר המלצה (SMS)", channel: "sms", messageType: "nps_survey", subject: null, body: NPS_SURVEY_SMS_BODY, noticeKind: "nps_survey" },
  {
    name: "סקר המלצה (אימייל)",
    channel: "email",
    messageType: "nps_survey",
    subject: "שאלה אחת קצרה מ-{שם העסק}",
    body: NPS_SURVEY_EMAIL_BODY,
    noticeKind: "nps_survey",
  },
];

// TKT-05 (owner's answer (1031) א, migration _ticket_satisfaction_survey.sql): the satisfaction survey a ticket sends once at
// its close, a SERVICE message (its own type ticket_survey, server-only mark notice_kind 'ticket_survey'; constraint
// message_templates_ticket_survey_mark ties the two) carrying the link to the customer's answer page. Seeded by
// app.seed_ticket_survey_templates with the wording version below the first time a ticket closes with the survey on (unit test
// ticket-survey and db test 611 keep them equal). DRAFT wording until the lawyer edits it.
export const TICKET_SURVEY_WORDING_VERSION = "csat-draft-1";

const TICKET_SURVEY_SMS_BODY = "שלום {שם פרטי}, הפנייה שלך אצל {שם העסק} נסגרה. איך היה הטיפול? נשמח לדירוג קצר מ-1 עד 5: {קישור לסקר}";
const TICKET_SURVEY_EMAIL_BODY =
  "שלום {שם פרטי}, הפנייה שלך אצל {שם העסק} נסגרה. נשמח לדעת איך היה הטיפול: דירוג קצר מ-1 עד 5, ואם תרצו, כמה מילים: {קישור לסקר}. לשאלות: {טלפון העסק}";

export const DEFAULT_TICKET_SURVEY_TEMPLATES: ReadonlyArray<{
  name: string;
  channel: MessageChannel;
  messageType: "ticket_survey";
  subject: string | null;
  body: string;
  noticeKind: "ticket_survey";
}> = [
  { name: "סקר שביעות רצון מפנייה (SMS)", channel: "sms", messageType: "ticket_survey", subject: null, body: TICKET_SURVEY_SMS_BODY, noticeKind: "ticket_survey" },
  {
    name: "סקר שביעות רצון מפנייה (אימייל)",
    channel: "email",
    messageType: "ticket_survey",
    subject: "איך היה הטיפול בפנייה שלך?",
    body: TICKET_SURVEY_EMAIL_BODY,
    noticeKind: "ticket_survey",
  },
];

/**
 * RET-02 / CAP-07 / CAL-16 / RET-03: a type only the system's own templates carry (constraints
 * message_templates_review_request_mark, message_templates_consent_confirm_mark, message_templates_booking_deposit_mark and
 * message_templates_nps_survey_mark); never offered to pick.
 */
export function isSystemOnlyType(type: MessageType): boolean {
  return type === "review_request" || type === "consent_confirm" || type === "booking_deposit" || type === "nps_survey" || type === "ticket_survey";
}

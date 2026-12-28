// MSG-03: a kept message drawn as a read-only timeline entry. Pure, so the wording is unit-tested.

export const MESSAGE_TIMELINE_TYPE = "message_log";

const OUTBOUND: Record<string, string> = { email: "אימייל יוצא", sms: "SMS יוצא", whatsapp: "הודעת WhatsApp יוצאת" };
// ECM-03: site = the site widget's chat box (a form dressed as a chat; the text is kept in public.site_chat_messages)
const INBOUND: Record<string, string> = { email: "אימייל נכנס", sms: "SMS נכנס", whatsapp: "הודעת WhatsApp נכנסת", site: "הודעה מהצ'אט באתר" };

const STATUS: Record<string, string> = {
  sent: "נשלחה.",
  delivered: "נמסרה.",
  read: "נקראה.",
  failed: "השליחה נכשלה.",
  received: "התקבלה.",
  // SMS-05b (021321): the send may have reached the provider (a timeout, a broken connection, an unreadable answer); it is
  // never sent twice. An SMS is settled by InforU's delivery report; an email has no report yet, so its line says only that.
  unknown: "לא ידוע אם נשלחה.",
};

const UNKNOWN_WAITING: Record<string, string> = { sms: "לא ידוע אם נשלחה; ממתינים לדוח מהספק." };

export type MessageEntryInput = {
  channel: string;
  direction: string;
  status: string;
  provider?: string | null;
  provider_error_code?: string | null;
  // SMS-05b (owner (430) א): when the message went out, for the "no delivery report" line
  sent_at?: string | null;
  // ECM-03: a site chat message's kind ('site_chat.new' | 'site_chat.repeat')
  template_code?: string | null;
};

/**
 * SMS-05b (owner (430) א, 18 November 2026): an InforU SMS still 'sent' 48 hours after sent_at got no delivery report. Display
 * only, judged against now when the timeline is drawn; the stored status never changes. Exactly 48 hours counts as past.
 */
export const NO_DELIVERY_REPORT_MS = 48 * 60 * 60 * 1000;
export const NO_DELIVERY_REPORT_TEXT = "אין דיווח מסירה.";

export function noDeliveryReport(message: MessageEntryInput, now: number): boolean {
  if (message.status !== "sent" || message.direction !== "outbound" || message.channel !== "sms" || message.provider !== "inforu") return false;
  const sent = message.sent_at ? Date.parse(message.sent_at) : NaN;
  return Number.isFinite(sent) && now - sent >= NO_DELIVERY_REPORT_MS;
}

// Owner (96): a message whose filled text passed the channel's cap is not sent and is logged with this code and NO
// provider (the system's own refusal; a provider's error code that happens to read the same is a provider failure).
// RVW-89: every final refusal of the SMS composer (app.sms_compose_core, 021247, and the codes it passes on from
// app.message_template_sendable, app.message_filled_problem, app.collection_customer_refusal and the link minters) has its
// own line; 'stale', 'paused' and 'site_url' are never final (the job is tried again), so they never reach a message row.
// A code not listed here keeps the plain "השליחה נכשלה.".
export const REFUSED: Record<string, string> = {
  too_long: "לא נשלחה: ארוכה מדי.",
  // CMP-02: a campaign's message refused at send time (app.campaign_job_refusal)
  campaign_cancelled: "לא נשלחה: הקמפיין בוטל.",
  // CMP-04: a sequence's message refused at send time (app.sequence_job_refusal); a paused one goes again on resume
  sequence_stopped: "לא נשלחה: הרצף נעצר לרשומה הזו.",
  sequence_paused: "לא נשלחה: הרצף הושהה. היא תישלח שוב כשהרצף יחודש.",
  sequence_changed: "לא נשלחה: הרצף השתנה.",
  sequence_gone: "לא נשלחה: הרצף נמחק.",
  campaign_changed: "לא נשלחה: הקמפיין השתנה.",
  campaign_gone: "לא נשלחה: הקמפיין נמחק.",
  campaign_recipient_gone: "לא נשלחה: הנמען הוסר מהקמפיין.",
  // owner (969) ב: the recipient is judged again against the campaign's segment when the message goes
  campaign_segment_left: "לא נשלחה: הנמען כבר לא בסגמנט של הקמפיין.",
  campaign_segment_gone: "לא נשלחה: הסגמנט של הקמפיין נמחק.",
  campaign_segment_unjudged: "לא נשלחה: לא ניתן היה לבדוק את תנאי הסגמנט.",
  // SMS-05c (owner (431)): marketing SMS are off until the owner turns them on
  marketing_sms_off: "לא נשלחה: שליחת SMS שיווקי עדיין לא פעילה.",
  unfilled_field: "לא נשלחה: שדה בהודעה לא התמלא (למשל כתובת או טלפון העסק בהגדרות המסמכים, או פרט חסר אצל הלקוח).",
  feature_off: "לא נשלחה: האפשרות כבויה או לא כלולה בחבילה.",
  link_blocked: "לא נשלחה: הקישורים החיצוניים של העסק כבויים.",
  link_invalid: "לא נשלחה: הקישור לביקורת לא תקין.",
  consent_missing: "לא נשלחה: אין הסכמה מתועדת לדיוור.",
  consent_suppressed: "לא נשלחה: הלקוח ביקש לא לקבל דיוור.",
  consent_blocked: "לא נשלחה: הכתובת או המספר חסומים לשליחה.",
  consent_unknown: "לא נשלחה: לא ניתן היה לבדוק הסכמה.",
  no_phone: "לא נשלחה: אין מספר טלפון.",
  address_changed: "לא נשלחה: פרטי הקשר של הלקוח השתנו.",
  no_customer: "לא נשלחה: אין לקוח להודעה.",
  record_gone: "לא נשלחה: הרשומה נמחקה.",
  customer_changed: "לא נשלחה: הלקוח השתנה.",
  not_found: "לא נשלחה: התבנית נמחקה.",
  inactive: "לא נשלחה: התבנית כבויה.",
  template_changed: "לא נשלחה: התבנית השתנתה.",
  // (821) א: an automation's WhatsApp: the rule was removed, or a payment rule's template is not a service one
  automation_gone: "לא נשלחה: האוטומציה נמחקה.",
  service_only: "לא נשלחה: כלל של תשלום שנכשל שולח רק תבנית שירות.",
  // owner (896) ב: a collection message from an automation while the customer has no open debt; (884) ב: the meeting link
  no_open_debt: "לא נשלחה: אין ללקוח חוב פתוח.",
  link_refused: "לא נשלחה: לא ניתן היה ליצור את הקישור לפגישה.",
  field_not_allowed: "לא נשלחה: בתבנית שדה שלא מתאים לסוג ההודעה.",
  external_link: "לא נשלחה: בתבנית קישור חיצוני.",
  glued_address: "לא נשלחה: בתבנית כתובת צמודה לטקסט.",
  offer: "לא נשלחה: בתבנית מחיר, הנחה או מילה שיווקית.",
  meeting_changed: "לא נשלחה: הפגישה השתנתה.",
  document_changed: "לא נשלחה: המסמך השתנה.",
  request_changed: "לא נשלחה: הבקשה השתנתה.",
  card_changed: "לא נשלחה: הכרטיסייה השתנתה.",
  reminder_off: "לא נשלחה: התזכורת כובתה.",
  // QUO-18: a quote that is no longer on offer (answered, cancelled, expired, a newer version), and closed customer pages
  quote_changed: "לא נשלחה: ההצעה כבר לא פתוחה, או שנשלחה גרסה חדשה שלה.",
  pages_closed: "לא נשלחה: הדפים ללקוחות של העסק סגורים, ולכן הקישור להצעה לא נפתח.",
  // owner (400) א: "ביטול כל הקישורים" stopped the quote's automatic reminders until the quote is sent again
  // DOC-15 part 3: a waiting automatic document email after the business chose the invoicing provider to send documents
  delivery_changed: "לא נשלחה: העסק בחר שספק החשבוניות ישלח את המסמכים.",
  // DOC-15 part 3 and EML-06's scheduled card email: the sending person may no longer send it
  sender_gone: "לא נשלחה: מי ששלח אותה כבר לא חבר פעיל בעסק, או שכבר לא יכול לשלוח אותה.",
  // EML-06: too long only because of the sending person's signature (021553)
  signature_too_long: "לא נשלחה: חתימת השולח ארוכה מדי להודעה הזו.",
  reminders_stopped: "לא נשלחה: התזכורות להצעה נעצרו כשבוטלו כל הקישורים שלה.",
  stage_off: "לא נשלחה: שלב התזכורת כובה.",
  business_off: "לא נשלחה: התזכורות לעסק כבויות.",
  debt_settled: "לא נשלחה: החוב שולם.",
  messages_off: "לא נשלחה: ההודעות ללקוח כבויות.",
  not_writable: "לא נשלחה: העסק לא פעיל.",
  business: "לא נשלחה: העסק לא פעיל.",
  not_sms: "לא נשלחה: ההודעה לא מתאימה לערוץ.",
  unsupported: "לא נשלחה: סוג ההודעה לא נתמך בערוץ הזה.",
  service_type: "לא נשלחה: סוג ההודעה לא נתמך בערוץ הזה.",
  no_link_field: "לא נשלחה: התבנית השתנתה.",
  not_a_meeting_message: "לא נשלחה: התבנית השתנתה.",
  link: "לא נשלחה: לא ניתן היה ליצור קישור.",
  changed: "לא נשלחה: ההודעה השתנתה בזמן ההכנה.",
  // EML-01: the email composer's own final codes (021275)
  not_email: "לא נשלחה: ההודעה לא מתאימה לערוץ.",
  no_address: "לא נשלחה: אין כתובת אימייל.",
  bad_address: "לא נשלחה: כתובת האימייל לא תקינה.",
  bad_subject: "לא נשלחה: שורת הנושא לא תקינה.",
  subject_too_long: "לא נשלחה: שורת הנושא ארוכה מדי.",
  attachment_changed: "לא נשלחה: קובץ מצורף כבר לא זמין לשליחה.",
  attachments_too_large: "לא נשלחה: הקבצים המצורפים גדולים מדי.",
  // WA-03 outbound: the WhatsApp composer's own final codes (021498) and the worker's
  not_whatsapp: "לא נשלחה: ההודעה לא מתאימה לערוץ.",
  window_closed: "לא נשלחה: עברו 24 שעות מההודעה האחרונה של הלקוח, ואפשר לשלוח רק תבנית מאושרת.",
  no_number: "לא נשלחה: אין לעסק מספר WhatsApp מחובר ומאומת.",
  template_not_approved: "לא נשלחה: התבנית כבר לא מאושרת ב-WhatsApp.",
  whatsapp_balance_expired: "לא נשלחה: לא הייתה יתרה בארנק WhatsApp במשך 24 שעות.",
  no_price: "לא נשלחה: עוד לא נקבע מחיר להודעות מהסוג הזה.",
  secret_unreadable: "לא נשלחה: לא ניתן היה לקרוא את פרטי החיבור של המספר. כדאי לחבר אותו מחדש.",
  whatsapp_unsupported: "לא נשלחה: הודעות אוטומטיות ב-WhatsApp עוד לא נשלחות מהמספר המחובר.",
  whatsapp_sender_gone: "לא נשלחה: מי ששלח אותה כבר לא חבר פעיל בעסק.",
  window_other_number: "לא נשלחה: מספר הטלפון ברשומה השתנה אחרי ההודעה האחרונה של הלקוח, ואפשר לשלוח רק תבנית מאושרת.",
  window_other_connection: "לא נשלחה: הלקוח כתב למספר אחר של העסק, שכבר לא מחובר, ואפשר לשלוח רק תבנית מאושרת.",
  marketing_envelope: "לא נשלחה: בתבנית השיווקית חסרים המילה \"פרסומת\" או שורת ההסרה.",
  // WA-07 (1025) א: the automatic out-of-hours reply
  auto_reply_off: "לא נשלחה: התשובה האוטומטית מחוץ לשעות העבודה כובתה.",
  auto_reply_changed: "לא נשלחה: התשובה האוטומטית השתנתה.",
  // SUB-08, owner (789) ב: the card-update notice after a failed automatic charge (app.recurring_card_update_refusal)
  charge_changed: "לא נשלחה: החיוב השתנה.",
  cycle_settled: "לא נשלחה: המחזור כבר שולם או נגבה.",
  billing_changed: "לא נשלחה: החיוב החוזר כבר לא פעיל.",
  notice_off: "לא נשלחה: ההודעה ללקוח על חיוב שנכשל כובתה.",
  card_saved: "לא נשלחה: הלקוח כבר עדכן את אמצעי התשלום.",
  page_gone: "לא נשלחה: הדף לעדכון אמצעי התשלום כבר לא זמין.",
  // CAP-07 double opt-in: the confirmation of an awaiting consent (app.consent_confirmation_refusal)
  confirmation_changed: "לא נשלחה: בקשת האישור השתנתה.",
  confirmation_closed: "לא נשלחה: כבר אי אפשר לאשר את ההרשמה (פג תוקף, אושרה, הכתובת השתנתה או נחסמה).",
  confirmation_pages_closed: "לא נשלחה: הדפים ללקוחות של העסק סגורים, ולכן קישור האישור לא נפתח.",
  // CAL-16 (owner (960) ב): the unpaid deposit's reminder (app.booking_deposit_refusal)
  deposit_changed: "לא נשלחה: התזכורת על המקדמה השתנתה.",
  deposit_paid: "לא נשלחה: המקדמה כבר שולמה.",
  deposit_closed: "לא נשלחה: קישור התשלום של המקדמה כבר לא פתוח.",
  // RET-03 follow-up (owner (977) א): the NPS survey (app.nps_survey_refusal)
  survey_answered: "לא נשלחה: הלקוח כבר ענה על הסקר.",
  survey_expired: "לא נשלחה: עבר המועד של הסקר.",
  survey_pages_closed: "לא נשלחה: הדפים ללקוחות של העסק סגורים, ולכן קישור הסקר לא נפתח.",
  // TKT-05 (owner (1031) א): the ticket's satisfaction survey (app.ticket_survey_refusal)
  ticket_reopened: "לא נשלחה: הפנייה נפתחה מחדש או הועברה לסל המחזור.",
};

/** The entry's label: channel and direction ("SMS יוצא"); an unknown channel reads "הודעה". */
export function messageEntryLabel(message: MessageEntryInput): string {
  if (message.channel === "site" && message.template_code === SITE_CHAT_REPEAT) return "פנייה חוזרת מהצ'אט באתר";
  const labels = message.direction === "inbound" ? INBOUND : OUTBOUND;
  return labels[message.channel] ?? (message.direction === "inbound" ? "הודעה נכנסת" : "הודעה יוצאת");
}

/** The entry's line: the delivery status only (the text itself is not kept in the system). */
export function messageEntryText(message: MessageEntryInput, now: number = Date.now()): string {
  if (message.status === "failed" && !message.provider && message.provider_error_code && Object.prototype.hasOwnProperty.call(REFUSED, message.provider_error_code)) {
    return REFUSED[message.provider_error_code];
  }
  // a row written before 021321 kept 'failed' with the adapter's unknown_* code and a provider: it reads the same way
  const unknown =
    message.direction !== "inbound" &&
    (message.status === "unknown" || (message.status === "failed" && !!message.provider && (message.provider_error_code ?? "").startsWith("unknown_")));
  if (unknown) {
    return Object.prototype.hasOwnProperty.call(UNKNOWN_WAITING, message.channel) ? UNKNOWN_WAITING[message.channel] : STATUS.unknown;
  }
  if (noDeliveryReport(message, now)) return NO_DELIVERY_REPORT_TEXT;
  return STATUS[message.status] ?? "";
}

/**
 * Pinned entries first (messages are never pinned), then newest first; entries at the same moment keep their order.
 * The page shows one time window: when either list came back full (its own limit reached), anything older than that
 * list's oldest item is left out of the other one too, so nothing older shows above a gap and nothing repeats or
 * jumps if a later page is added with the same window.
 */
export function mergeTimeline<T extends { pinned: boolean; occurredAt: string }>(
  entries: T[],
  messages: T[],
  full: { entries: boolean; messages: boolean } = { entries: false, messages: false },
): T[] {
  if (messages.length === 0) return entries;
  const time = (x: T) => Date.parse(x.occurredAt);
  const pinned = entries.filter((e) => e.pinned);
  const unpinned = entries.filter((e) => !e.pinned);
  const floors = [
    full.entries && unpinned.length > 0 ? Math.min(...unpinned.map(time)) : -Infinity,
    full.messages ? Math.min(...messages.map(time)) : -Infinity,
  ];
  const floor = Math.max(...floors);
  const rest = [...unpinned, ...messages].filter((x) => time(x) >= floor).sort((a, b) => time(b) - time(a));
  return [...pinned, ...rest];
}

// WA-03 (747 א): a WhatsApp message keeps its text; WA-05 (owner (769) א): a media item is kept as a file of the record
// (or the reason it was not), a location keeps its point. A contact card shows its kind only.
const WHATSAPP_TYPE: Record<string, string> = {
  image: "תמונה",
  audio: "הודעה קולית",
  video: "סרטון",
  document: "מסמך",
  sticker: "מדבקה",
  location: "מיקום",
  contacts: "כרטיס איש קשר",
  reaction: "תגובה בסמל",
  order: "הזמנה",
  interactive: "בחירה מתפריט",
  button: "לחיצה על כפתור",
};

/** WA-05: why a media item was not kept (the codes of whatsapp_messages.media_code). */
export const WHATSAPP_MEDIA_NOT_STORED: Record<string, string> = {
  type: "סוג הקובץ לא נתמך",
  size: "הקובץ גדול מ-25MB",
  quota: "נגמר נפח האחסון של החבילה",
  gone: "הקובץ כבר לא זמין ב-WhatsApp",
  provider: "ההורדה מ-WhatsApp נכשלה",
  connection: "החיבור ל-WhatsApp לא פעיל",
  record_gone: "הרשומה בסל המחזור",
  feature_off: "WhatsApp לא כלול בחבילה",
  daily_limit: "הגעתם למכסת הקבצים היומית",
  unavailable: "הורדת קבצים מ-WhatsApp לא פעילה כרגע",
  expired: "הקובץ לא הורד בזמן",
};

const WHATSAPP_MEDIA_TYPES = new Set(["image", "audio", "video", "document", "sticker"]);

export type WhatsAppEntryContent = {
  type: string;
  body: string | null;
  mediaState?: string | null;
  mediaCode?: string | null;
  mediaFileId?: string | null;
  latitude?: number | null;
  longitude?: number | null;
};

/** WA-05: the line under a media item: kept, on its way, removed, or why it was not kept; null when there is no media. */
export function whatsappMediaLine(content: WhatsAppEntryContent): string | null {
  if (!WHATSAPP_MEDIA_TYPES.has(content.type)) return null;
  const kind = WHATSAPP_TYPE[content.type];
  if (content.mediaState === "stored") return content.mediaFileId ? `(${kind}; נשמר בקבצי הרשומה)` : `(${kind}; הקובץ הוסר מהרשומה)`;
  if (content.mediaState === "pending") return `(${kind}; הקובץ נשמר בקרוב)`;
  if (content.mediaState === "not_stored") return `(${kind}; לא נשמר: ${WHATSAPP_MEDIA_NOT_STORED[content.mediaCode ?? ""] ?? "סיבה לא ידועה"})`;
  return `(${kind}; התוכן לא נשמר במערכת)`;
}

/** WA-05: a location's map link (Google Maps by its point), or null. */
export function whatsappLocationUrl(content: Pick<WhatsAppEntryContent, "latitude" | "longitude">): string | null {
  const { latitude, longitude } = content;
  if (typeof latitude !== "number" || typeof longitude !== "number" || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  return `https://www.google.com/maps?q=${latitude},${longitude}`;
}

/** The entry's line for a WhatsApp message: its text, else its kind, then the delivery status of an outbound one. */
export function whatsappEntryText(message: MessageEntryInput, content: WhatsAppEntryContent | undefined, now: number = Date.now()): string {
  const status = message.direction === "inbound" ? "" : messageEntryText(message, now);
  const kind = content ? (WHATSAPP_TYPE[content.type] ?? "הודעה בלי טקסט") : null;
  const media = content ? whatsappMediaLine(content) : null;
  const point = content?.type === "location" && whatsappLocationUrl(content) ? `(${kind}: ${content.latitude}, ${content.longitude})` : null;
  const extra = media ?? point;
  const text = content?.body ? (extra ? `${content.body}\n${extra}` : content.body) : (extra ?? (kind ? `(${kind}; התוכן לא נשמר במערכת)` : ""));
  if (!text) return status || STATUS[message.status] || "";
  return status ? `${text}\n${status}` : text;
}

/** ECM-03: the kind of a site chat message on an existing record (021931, messages.template_code). */
export const SITE_CHAT_REPEAT = "site_chat.repeat";

/**
 * ECM-03 (owner (996) א's rule): the line of a repeat inquiry from the site chat. An unproven visitor's text is never written
 * into an existing record's conversation; it is in the inquiry entry on the timeline, like every public form's.
 */
export const SITE_CHAT_REPEAT_TEXT = "פנייה חוזרת מהצ'אט באתר, מאדם שלא אומת. הטקסט שכתב נמצא ברישום הפנייה בציר הזמן של הרשומה.";

/** ECM-03: a site chat message: the visitor's kept text (public.site_chat_messages), the repeat line, else the status. */
export function siteChatEntryText(message: MessageEntryInput, body: string | undefined, now: number = Date.now()): string {
  if (message.template_code === SITE_CHAT_REPEAT) return SITE_CHAT_REPEAT_TEXT;
  return body && body.trim() !== "" ? body : messageEntryText(message, now);
}

/** CAP-14 / EML-04: the kept subject and plain text of an inbound email (public.email_messages). */
export type EmailEntryContent = {
  subject: string | null;
  body: string | null;
  attachmentCount: number;
  senderVerified?: boolean;
  // owner (784) א: how many of its attachments are kept as files of the record now, and why others were not kept
  storedFiles?: number;
  notStored?: Record<string, number> | null;
  // owner (814) ב: the staff a stored customer reply was forwarded to (names; staff-facing only)
  forwardedTo?: string[];
  // owner (817) ב: not forwarded because the business switched the forward of replies off
  forwardOff?: boolean;
};

/** Owner (817) ב: under a stored reply that was not forwarded because the business switched forwards off. */
export const EMAIL_FORWARD_OFF_TEXT = "לא הועבר לאימייל (כבוי בהגדרות העסק)";

/** Owner (814) ב: the line under a stored reply that was forwarded to people's own mailboxes, or null. */
export function emailForwardedLine(names: readonly string[] | undefined, forwardOff = false): string | null {
  if (forwardOff) return EMAIL_FORWARD_OFF_TEXT;
  const list = [...new Set((names ?? []).map((n) => n.trim()).filter(Boolean))];
  // review (low): written when the forward is queued, so it says "sent to be forwarded", not "forwarded"
  return list.length > 0 ? `נשלח להעברה אל: ${list.join(", ")}` : null;
}

/** EML-04 / CAP-14: shown under an inbound email whose From address the provider did not prove (DMARC) */
export const UNVERIFIED_SENDER_TEXT = "שולח לא מאומת";

/** owner (784) א: why an attachment was not kept (the codes of app.email_attachments.code). */
export const EMAIL_ATTACHMENT_NOT_STORED: Record<string, string> = {
  too_many: "יותר מ-10 קבצים באימייל אחד",
  type: "סוג הקובץ לא נתמך",
  size: "הקובץ ריק או גדול מ-25MB",
  daily_limit: "הגעתם למכסת הקבצים היומית",
  quota: "נגמר נפח האחסון של החבילה",
  record_gone: "הרשומה בסל המחזור",
  feature_off: "קליטת אימייל לא כלולה בחבילה",
  provider: "הקובץ לא התקבל מספק האימייל",
  unavailable: "הקובץ לא התקבל מספק האימייל",
  expired: "הקובץ לא נשמר בזמן",
};

/** owner (784) א: the stored {code: count} of email_messages.attachments_not_stored, numbers only. */
export function notStoredCounts(value: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) return out;
  for (const [code, n] of Object.entries(value)) if (typeof n === "number" && Number.isInteger(n) && n > 0) out[code] = n;
  return out;
}

/**
 * Owner (812) ב: one line per reason an attachment was not kept, "קובץ מצורף לא נשמר: <סיבה>" (with the count when more than
 * one), from the closed list only: no file name, no content. Codes outside the list are left out (a BCC entry's metadata can
 * be written by its author too).
 */
export function attachmentNotStoredLines(notStored: Record<string, number> | null | undefined): string[] {
  const byReason = new Map<string, number>();
  for (const [code, n] of Object.entries(notStored ?? {})) {
    const reason = Object.hasOwn(EMAIL_ATTACHMENT_NOT_STORED, code) ? EMAIL_ATTACHMENT_NOT_STORED[code] : null;
    if (!reason || typeof n !== "number" || !Number.isInteger(n) || n <= 0) continue;
    byReason.set(reason, (byReason.get(reason) ?? 0) + n);
  }
  return [...byReason].map(([reason, n]) => (n === 1 ? `קובץ מצורף לא נשמר: ${reason}` : `${n} קבצים מצורפים לא נשמרו: ${reason}`));
}

/** owner (784) א: the attachment lines of an inbound email: how many are kept, why others were not; null when none came. */
export function emailAttachmentLines(content: EmailEntryContent): string[] {
  if (content.attachmentCount <= 0) return [];
  const stored = Math.max(0, content.storedFiles ?? 0);
  const notStoredLines = attachmentNotStoredLines(content.notStored);
  const notStored = Object.entries(content.notStored ?? {})
    .filter(([code, n]) => Object.hasOwn(EMAIL_ATTACHMENT_NOT_STORED, code) && typeof n === "number" && Number.isInteger(n) && n > 0)
    .reduce((sum, [, n]) => sum + n, 0);
  const lines: string[] = [];
  if (stored > 0) lines.push(`קבצים מצורפים: ${stored}`);
  lines.push(...notStoredLines);
  const rest = content.attachmentCount - stored - notStored;
  if (rest > 0) {
    if (stored === 0 && notStored === 0) {
      lines.push(rest === 1 ? "(קובץ מצורף אחד לא נשמר במערכת)" : `(${rest} קבצים מצורפים לא נשמרו במערכת)`);
    } else {
      lines.push(rest === 1 ? "(עוד קובץ אחד לא זמין)" : `(עוד ${rest} קבצים לא זמינים)`);
    }
  }
  return lines;
}

/**
 * The entry's line for an email: the subject, the plain text and its attachments (owner (784) א: the kept ones are record
 * files, linked under the entry), then the delivery status of an outbound one; without kept content, the status line as
 * before.
 */
export function emailEntryText(message: MessageEntryInput, content: EmailEntryContent | undefined, now: number = Date.now()): string {
  const status = message.direction === "inbound" ? "" : messageEntryText(message, now);
  if (!content) return status || messageEntryText(message, now);
  const attachments = emailAttachmentLines(content).join("\n") || null;
  const unverified = message.direction === "inbound" && content.senderVerified === false ? `(${UNVERIFIED_SENDER_TEXT})` : null;
  const forwarded = message.direction === "inbound" ? emailForwardedLine(content.forwardedTo, content.forwardOff === true) : null;
  const parts = [unverified, content.subject ? `נושא: ${content.subject}` : null, content.body, attachments, forwarded, status || null].filter(
    (part): part is string => !!part,
  );
  return parts.length > 0 ? parts.join("\n") : STATUS[message.status] || "";
}

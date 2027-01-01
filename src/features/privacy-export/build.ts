import { strToU8, Zip, ZipDeflate, ZipPassThrough } from "fflate";

import { printsTimelineEntry } from "@/features/print/print";

// PRV-02: everything about one person in one ZIP. Pure helpers (no database), shared by the route and the unit test.

export type PersonKind = "lead" | "contact";
export type Row = Record<string, unknown>;

/** The records that are this person: the lead(s), the contact made from them, and the deals linked to them. */
export type PersonIds = { lead: string[]; contact: string[]; deal: string[] };

/** A stored file to put in the ZIP: its id and name, where it is, and the size its row declares. */
export type StoredFile = { id: string; name: string; path: string; declaredBytes: number };

// the stored files go into the ZIP up to this total, counted by their real length; past it, README.txt lists them
export const FILES_MAX_BYTES = 100 * 1024 * 1024;

/** One PostgREST `or` filter for rows linked to any of the person's records; null when there is none to look for. */
export function personLinkFilter(ids: PersonIds): string | null {
  const parts: string[] = [];
  if (ids.lead.length) parts.push(`lead_id.in.(${ids.lead.join(",")})`);
  if (ids.contact.length) parts.push(`contact_id.in.(${ids.contact.join(",")})`);
  if (ids.deal.length) parts.push(`deal_id.in.(${ids.deal.join(",")})`);
  return parts.length ? parts.join(",") : null;
}

/** Ids without repeats or empty values, in first-seen order. */
export function uniqueIds(values: Array<unknown>): string[] {
  const seen = new Set<string>();
  for (const v of values) if (typeof v === "string" && v) seen.add(v);
  return [...seen];
}

/**
 * Someone else's private note never leaves the system in an export, even for an admin who may read it on screen: the
 * same rule as printing (`printsTimelineEntry`). The files attached to such a note go with it.
 */
export function withoutOthersPrivate(activities: Row[], files: Row[], userId: string): { activities: Row[]; files: Row[] } {
  const hidden = new Set<string>();
  const kept = activities.filter((a) => {
    const keep = printsTimelineEntry({ isPrivate: a.is_private === true, createdBy: typeof a.created_by === "string" ? a.created_by : null }, userId);
    if (!keep && typeof a.id === "string") hidden.add(a.id);
    return keep;
  });
  return { activities: kept, files: files.filter((f) => !(typeof f.activity_id === "string" && hidden.has(f.activity_id))) };
}

/** A file name that is safe inside the ZIP on every system, prefixed by the file's id so two files never clash. */
export function zipFileName(id: string, name: string): string {
  const clean =
    [...name]
      .map((ch) => (ch.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(ch) ? "_" : ch))
      .join("")
      .trim() || "file";
  return `files/${id}-${clean.slice(0, 150)}`;
}

/** How many rows of data the export holds (every array in the sections, lookups left out). */
export function countRows(sections: Record<string, unknown>): number {
  let rows = 0;
  for (const [key, value] of Object.entries(sections)) {
    if (key === "lookups") continue;
    if (Array.isArray(value)) rows += value.length;
  }
  return rows;
}

export const PERSON_EXPORT_README = `ייצוא כל המידע על אדם אחד

בקובץ person.json נמצא כל מה שהעסק שומר על האדם, כפי שמי שהוריד את הקובץ רשאי לראות:
- people: הליד ואיש הקשר (כולל רשומות שנוצרו מהליד בהמרה)
- deals, deal_contacts: העסקאות שקשורות אליו
- contact_channels, contact_companies, contact_relations: טלפונים ואימיילים נוספים, חברות וקשרים
- activities: ציר הזמן (שיחות, הערות, הודעות)
- tasks, meetings: משימות ופגישות
- files: רשימת הקבצים; הקבצים עצמם בתיקייה files
- quotes, quote_lines: הצעות מחיר
- quote_decisions: אישור או דחייה של הצעת מחיר: שם החותם, מספר זהות, החתימה, כתובת IP, הדפדפן וסיבת הדחייה
- quote_views: מתי הצעות המחיר נצפו וכמה פעמים
- quote_payment_steps: לוח התשלומים של הצעות המחיר
- orders, order_lines: ההזמנות (כלקוח, כאיש הקשר למשלוח או בעסקאות) והשורות שלהן
- order_payment_steps: לוח התשלומים של ההזמנות
- payments: תשלומים שהתקבלו ונרשמו על איש הקשר או העסקאות
- payment_refunds: ההחזרים של התשלומים האלה
- payment_links: קישורי תשלום שנוצרו לאיש הקשר ולהצעות, להזמנות ולמסמכים שלו (סכום, מספר תשלומים, יום אחרון ומצב)
- punch_cards, punch_card_uses: הכרטיסיות של איש הקשר והכניסות שנוצלו בהן (כרטיסייה שלקוח אחר שילם עליה מסומנת "נפתחה ממסמך של לקוח אחר" בשדה opened_from); punch_cards_held_before: כרטיסיות שהיו שלו והועברו לאחר, עם התקופה שבה היו שלו והכניסות שנוצלו בה; punch_cards_paid: כרטיסיות שהוא שילם עליהן ושרשומות על מקבל שירות אחר (פרטי הקנייה בלבד)
- customer_holds: סימוני "לא למכור עד הסדרת חוב" על איש הקשר
- customer_prices: מחירים מיוחדים שהעסק קבע לאיש הקשר
- tickets: פניות השירות שנפתחו לאיש הקשר או לליד
- ticket_replies: התשובות שנרשמו בפניות האלה (ערוץ והערה)
- ticket_survey_responses: הדירוג שנתן בסקר שביעות הרצון בסגירת פנייה (1 עד 5 ויום)
- ticket_survey_comments: ההערה שכתב בסקר לצד הדירוג
- expenses: הוצאות שהעסק שילם לאיש הקשר כספק (סכום, תיאור ומספר המסמך שלו; הקבלות נמצאות בין הקבצים). מופיעות רק כשמי שהפיק את הקובץ רשאי לראות עלויות
- order_decisions: אישור או דחייה של הזמנה בקישור: שם החותם, מספר זהות, החתימה, כתובת IP, הדפדפן וסיבת הדחייה
- accounting_documents: מסמכים חשבונאיים (חשבוניות וקבלות) שהופקו מחוץ למערכת ונרשמו על איש הקשר או העסקאות
- accounting_document_lines: השורות של המסמכים החשבונאיים
- payment_promises: הבטחות תשלום שנרשמו על איש הקשר או על המסמכים שלו, עם הערת הגבייה
- recurring_billings, recurring_billing_lines, recurring_billing_cycles, recurring_billing_events: החיובים החוזרים של איש הקשר, השורות שלהם, המחזורים וההיסטוריה
- recurring_charge_methods: הכרטיס השמור לחיוב אוטומטי של החיובים החוזרים, לתצוגה בלבד: ארבע הספרות האחרונות והתוקף (מספר הכרטיס לא נשמר אצלנו)
- privacy_requests: בקשות פרטיות שקשורות לליד או לאיש הקשר
- deal_lines: השורות (מוצרים ושירותים) של העסקאות
- task_checklist_items: השלבים של המשימות
- messages: יומן ההודעות שנשלחו לליד או לאיש הקשר או התקבלו מהם (ערוץ, סטטוס וזמנים, בלי תוכן)
- whatsapp_messages: הטקסט של הודעות WhatsApp שנשלחו אליו או התקבלו ממנו
- email_messages: הנושא והטקסט של אימיילים שהתקבלו ממנו (קבצים מצורפים שנשמרו נמצאים בין קבצי הרשומה)
- site_chat_messages: הטקסט של הודעות שכתב בצ'אט שבאתר העסק
- email_tracking: כמה פעמים נפתחו האימיילים שנשלחו אליו מהכרטיס ונלחץ בהם קישור, ומתי (רק כשהעסק הפעיל מעקב; בלי כתובת IP)
- library_links: פריטים מספריית התוכן שנשלחו אליו בקישור אישי, ומתי נפתחו
- service_calls: קריאות השירות שנפתחו לאיש הקשר או לעסקאות שלו (סוג, חלון הגעה, סטטוס ותיאור)
- assets: הנכסים שהותקנו אצל איש הקשר או בעסקאות שלו (מוצר, מספר סידורי, כתובת ואחריות)
- projects, project_events: הפרויקטים שנפתחו לאיש הקשר או לעסקאות שלו, וציר הזמן שלהם (שינויי שלב, תאריכים, משימות שבוצעו)
- custom_object_records: רשומות של אובייקטים מותאמים (למשל נכס או פוליסה) שמקושרות לאיש הקשר או לעסקאות שלו, עם השדות שלהן
- signature_documents: מסמכים שנשלחו לחתימה, עם הנוסח המלא כפי שנשלח והמצב שלהם
- signature_signatures: החתימות על המסמכים האלה: שם החותם, מספר זהות, החתימה, כתובת IP והדפדפן
- segment_members: הסגמנטים (רשימות ידניות) שהאדם הוכנס אליהם
- consents: הסכמות לדיוור והסרות
- nps_responses: ציוני סקר ההמלצה שנרשמו לו או שנתן בדף הסקר (ציון ויום)
- nps_response_comments: ההערות שכתב בדף הסקר לצד הציון
- referral_links: קישורי ההפניה האישיים שלו (חבר מביא חבר)
- booking_waitlist_entries: הימים שביקש לחכות להם ברשימת ההמתנה של דף קביעת תור
- class_enrollments: השיעורים הקבוצתיים שנרשם אליהם, ההמתנה והנוכחות
- meeting_policy_events: מה עשתה מדיניות הביטול בפגישות שלו (כניסה שירדה, דמי ביטול, מקדמה)
- form_submissions: פניות מטפסים
- lookups: שמות של סטטוסים, מקורות, שלבים, סגמנטים, משתמשים ושדות, כדי לקרוא את המזהים

הערות פרטיות של אחרים והקבצים שלהן, ורשומות שאין לך הרשאה לראות, לא נכללות.
`;

/**
 * The tables of the full export (EXPORT_TABLES) a person's export carries, each as its own section of person.json
 * (leads and contacts under `people`). A table of the full export that reaches a person (a lead, contact or deal id,
 * or a document, payment, quote, order, task, meeting or promise of theirs) is either here or in
 * PERSON_EXPORT_LEFT_OUT with the reason (unit test person-export-tables).
 */
export const PERSON_EXPORT_TABLES = [
  "leads",
  "contacts",
  "deals",
  "deal_contacts",
  "deal_lines",
  "contact_channels",
  "contact_companies",
  "contact_relations",
  "activities",
  "tasks",
  "task_checklist_items",
  "meetings",
  "files",
  "quotes",
  "quote_lines",
  "quote_decisions",
  "quote_views",
  "quote_payment_steps",
  "orders",
  "order_lines",
  "order_payment_steps",
  "order_decisions",
  "payments",
  "payment_refunds",
  "payment_links",
  "punch_cards",
  "punch_card_uses",
  "customer_holds",
  "customer_prices",
  // TKT-01
  "tickets",
  "ticket_replies",
  // TKT-05
  "ticket_survey_responses",
  "ticket_survey_comments",
  // EXP-01, owner (911) ב: the expenses paid to the person as a supplier
  "expenses",
  "payment_promises",
  "recurring_billings",
  "recurring_billing_lines",
  "recurring_billing_cycles",
  "recurring_billing_events",
  "recurring_charge_methods",
  "accounting_documents",
  "accounting_document_lines",
  "privacy_requests",
  "messages",
  "whatsapp_messages",
  "email_messages",
  "site_chat_messages",
  "email_tracking",
  "library_links",
  "projects",
  "project_events",
  // FLD-13
  "custom_object_records",
  // FSM-01
  "assets",
  // FSM-02
  "service_calls",
  "signature_documents",
  "signature_signatures",
  "segment_members",
  "consents",
  "nps_responses",
  "nps_response_comments",
  "referral_links",
  "booking_waitlist_entries",
  "class_enrollments",
  "meeting_policy_events",
  "form_submissions",
] as const;

/** Tables of the full export that reach a person but stay out of the person's export, and why. */
export const PERSON_EXPORT_LEFT_OUT: Readonly<Record<string, string>> = {
  custom_object_types: "FLD-13: the business's own object types (names and icon), not the person's data; the person's records are in",
  cancellation_policies: "PKG-04: the business's own policy settings, not the person's data",
  deal_stage_checks: "PLB-01: which checklist items of the stage the staff ticked on a deal (ids and the staff member), not the person's data",
  order_deliveries: "ORD-07: a delivery's status, carrier and tracking number; no personal detail (the orders are in)",
  order_delivery_lines: "ORD-07: ids and quantities of what a delivery held; the order lines are in",
  commission_splits: "CMS-03: staff members' shares (user ids) of a deal's commission, not the person; the deal is in",
  campaign_recipients: "CMP-01: ids and states of the campaigns the person was a recipient of; the messages themselves (channel, status, times) are in messages",
  sequence_enrollments: "CMP-04: ids, steps and stop codes of the sequences the person was enrolled in; the messages themselves are in messages and the tasks in tasks",
  recurring_charges: "SUB-06: ids, amounts and codes of the automatic charges of the person's recurring billings; the payments they recorded and the billings are in",
  meeting_participants: "the staff members invited to a meeting (user ids), not the person",
  meeting_resources: "CAL-17: which of the business's rooms and equipment a meeting holds (ids), not the person; the meetings are in",
  payment_promise_documents: "ids only: which open documents a customer promise covered; the promises and documents are in",
  payment_allocations: "ids and amounts between payments and documents; the payments and documents are in",
  opening_credit_allocations: "ids and amounts of credit offsets against documents; the documents are in",
  message_templates: "the business's shared message texts (MSG-02); not about any person",
  document_templates: "the business's document texts (SGN-01); not about any person, nothing filled is stored",
  validation_rules: "the business's validation rules (FLD-11); not about any person",
  conversation_states: "the staff's inbox state of the conversation (MSG-07: assignee, status, times, channels); the messages themselves are in",
  approval_requests:
    "APR-02: a staff member's internal request to approve a draft quote's discount or amount (ids, amounts, staff notes); the quote itself is in",
  branches: "the business's branches (BRN-01); not about any customer (a record's branch id is in its row)",
  member_default_branches: "a staff member's default branch (BRN-01); not about any customer",
  project_stages: "the business's project stages (PRJ-01); not about any person",
  project_templates: "the business's project templates (PRJ-01); not about any person",
  time_entries: "PRJ-04: a staff member's hours on a project or task; not about the customer",
  invoice_document_inbox:
    "DOC-11: an open row is linked to no record (it matched no one); its customer details are kept until it is handled, cleared when assigned (the document itself is in) or dismissed, and when a contact holding the same tax id, email or phone is purged",
};

/** README.txt, with the files that were left out (over the size cap, or not readable). */
export function personExportReadme(skipped: string[]): string {
  return skipped.length
    ? `${PERSON_EXPORT_README}\nלא נכנסו לקובץ הזה ${skipped.length} קבצים (הגודל הכולל עובר 100 MB, או שהקובץ לא נמצא). אפשר להוריד אותם מהרשומה עצמה:\n${skipped.map((s) => `- ${s}`).join("\n")}\n`
    : PERSON_EXPORT_README;
}

/**
 * The ZIP as a stream: person.json, then one stored file per pull (read only when its turn comes, so at most one
 * file is held at a time), then README.txt. The cap counts the bytes really read, never the declared sizes.
 */
export function personZipStream(
  data: Row,
  files: StoredFile[],
  read: (path: string) => Promise<Uint8Array | null>,
  capBytes = FILES_MAX_BYTES,
): ReadableStream<Uint8Array> {
  let zip: Zip;
  let next = 0;
  let total = 0;
  const skipped: string[] = [];
  const add = (name: string, bytes: Uint8Array, compress: boolean) => {
    const entry = compress ? new ZipDeflate(name, { level: 6 }) : new ZipPassThrough(name);
    zip.add(entry);
    entry.push(bytes, true);
  };
  return new ReadableStream<Uint8Array>({
    start(controller) {
      zip = new Zip((error, chunk, final) => {
        if (error) {
          controller.error(error);
          return;
        }
        controller.enqueue(chunk);
        if (final) controller.close();
      });
      add("person.json", strToU8(JSON.stringify(data, null, 2)), true);
    },
    async pull() {
      // one file per pull, skipping those left out, so the reader's pace decides how much is read ahead
      while (next < files.length) {
        const f = files[next++];
        // a declared size alone already past the cap: not worth reading
        if (total + Math.max(0, f.declaredBytes) > capBytes) {
          skipped.push(f.name);
          continue;
        }
        let bytes: Uint8Array | null = null;
        try {
          bytes = await read(f.path);
        } catch {
          bytes = null;
        }
        if (!bytes || total + bytes.length > capBytes) {
          skipped.push(f.name);
          continue;
        }
        total += bytes.length;
        // stored files are mostly compressed already (PDF, images, Office); passed through as they are
        add(zipFileName(f.id, f.name), bytes, false);
        return;
      }
      add("README.txt", strToU8(personExportReadme(skipped)), true);
      zip.end();
    },
  });
}

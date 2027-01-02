import { byGender, DEFAULT_TERMS, type OrgTerms } from "@/features/terminology/terms";
import type { Json } from "@/lib/database.types";

/**
 * FLD-09 pipeline part B: the entry app.pipeline_conditions_cleanup() writes when a deleted pipeline took
 * conditions with it (action 'conditions_removed', changes {"fields": [{key, label, removed}]}), as one line
 * for the activity log. Null for any other entry or a shape it does not know.
 */
export function conditionRemovalNote(action: string, changes: Json): string | null {
  if (action !== "conditions_removed" || !changes || typeof changes !== "object" || Array.isArray(changes)) return null;
  const fields = changes.fields;
  if (!Array.isArray(fields)) return null;
  const labels = fields.flatMap((field) => {
    if (!field || typeof field !== "object" || Array.isArray(field)) return [];
    const label = typeof field.label === "string" && field.label !== "" ? field.label : typeof field.key === "string" ? field.key : null;
    return label ? [`"${label}"`] : [];
  });
  if (labels.length === 0) return null;
  return `תהליך המכירה נמחק; תנאים הוסרו משדות: ${labels.join(", ")}`;
}

/**
 * RVW-50: one line for entries whose details are not {old, new} pairs: a customer link of a quote or an order
 * (actions 'quote_link' / 'order_link', changes {"link": "created" | "revoked"}) and a person's removal (action
 * 'person_erase', changes {reason, counts}: the reason the owner or admin gave). Null for any other entry.
 */
export function auditEntryNote(action: string, changes: Json, terms: OrgTerms = DEFAULT_TERMS): string | null {
  const removal = conditionRemovalNote(action, changes);
  if (removal) return removal;
  if (!changes || typeof changes !== "object" || Array.isArray(changes)) return null;
  // PTL-02: an item opened from the customer's portal gets one more link of its own
  if ((action === "quote_link" || action === "document_link") && changes.via === "portal" && changes.link === "created") {
    return "נוצר קישור ללקוח מתוך האזור האישי שלו";
  }
  if (action === "portal_link") {
    if (changes.link === "created") return "נוצר קישור חדש לאזור האישי של הלקוח (קישור קודם, אם היה, הפסיק לעבוד)";
    if (changes.link === "revoked") return "הקישור לאזור האישי של הלקוח בוטל";
    return null;
  }
  // PRJ-07: a project's status link for the customer
  if (action === "project_status_link") {
    if (changes.link === "created") return "נוצר קישור חדש לעדכון הפרויקט ללקוח (קישור קודם, אם היה, הפסיק לעבוד)";
    if (changes.link === "revoked") return "הקישור לעדכון הפרויקט ללקוח בוטל";
    return null;
  }
  if (action === "statement_link") {
    if (changes.link === "created") return "נוצר קישור חדש לדף החשבון (קישור קודם, אם היה, הפסיק לעבוד)";
    if (changes.link === "revoked") return "הקישור לדף החשבון בוטל";
    return null;
  }
  if (action === "document_link") {
    if (changes.link === "created") return "נוצר קישור חדש ללקוח למסמך (קישור קודם, אם היה, הפסיק לעבוד)";
    if (changes.link === "revoked") return "הקישור ללקוח למסמך בוטל";
    return null;
  }
  if (action === "ad_report_link") {
    if (changes.link === "created") return "נוצר קישור לתמונה שמורה של דוח איכות הלידים";
    if (changes.link === "revoked") return "קישור לדוח איכות הלידים בוטל";
    return null;
  }
  if (action === "library_link") {
    if (changes.link === "created") return "נשלח ללקוח קישור אישי לפריט מספריית התוכן";
    if (changes.link === "revoked") return "קישור לפריט מספריית התוכן בוטל";
    return null;
  }
  if (action === "consent_link") {
    if (changes.link === "created") return "נוצר קישור חדש להעדפות הדיוור (הקישור הקודם מאפשר עוד רק הסרה)";
    return null;
  }
  if (action === "business_page_link") {
    if (changes.link === "created") return "נוצר קישור חדש לדף העסק (הקישור הקודם הפסיק לעבוד)";
    return null;
  }
  if (action === "landing_page_link") {
    if (changes.link === "created") return "נוצר קישור חדש לדף הנחיתה (הקישור הקודם הפסיק לעבוד)";
    return null;
  }
  if (action === "privacy_request_link") {
    if (changes.link === "created") return "נוצר קישור חדש לבקשות פרטיות (קישור קודם, אם היה, הפסיק לעבוד)";
    if (changes.link === "revoked") return "הקישור לבקשות פרטיות בוטל";
    return null;
  }
  // RVW-112: since owner (385) ב a quote holds several live links; a new one (from the screen, or in a message) ends none,
  // and "revoke" ends all of them. An order still has one link, replaced by a new one.
  if (action === "quote_link") {
    if (changes.link === "created" && changes.via === "message") return "נשלח ללקוח קישור נוסף בהודעה (הקישורים הקודמים ממשיכים לעבוד)";
    if (changes.link === "created") return "נוצר קישור נוסף ללקוח (הקישורים הקודמים ממשיכים לעבוד)";
    // owner (400) א: the revoke also stops the quote's automatic reminders; with no live link only the stop is logged
    if (changes.link === "revoked" && changes.reminders_stopped === true) return "כל הקישורים ללקוח בוטלו, והתזכורות האוטומטיות להצעה נעצרו";
    if (changes.link === "revoked") return "כל הקישורים ללקוח בוטלו";
    if (changes.reminders_stopped === true) return "התזכורות האוטומטיות להצעה נעצרו (לא היה קישור פעיל לבטל)";
    return null;
  }
  if (action === "order_link") {
    if (changes.link === "created") return "נוצר קישור חדש ללקוח (קישור קודם, אם היה, הפסיק לעבוד)";
    if (changes.link === "revoked") return "הקישור ללקוח בוטל";
    return null;
  }
  // ADM-03: the steps of a business deletion
  if (action === "org_deletion") {
    if (changes.step === "requested") return "בעל העסק ביקש למחוק את העסק (ממתין לאישור בקישור באימייל)";
    if (changes.step === "confirmed") return "בעל העסק אישר את מחיקת העסק בקישור באימייל; העסק במצב קריאה בלבד עד המחיקה";
    if (changes.step === "cancelled") return "בעל העסק ביטל את מחיקת העסק";
    return null;
  }
  // owner (1132) ב: a merge moved the customer a quote was sent for to the kept record (ids only, never shown)
  if (action === "customer_merged") {
    if (changes.kind === "contact") {
      // in the business's own words (FLD-10)
      const contact = terms.contact;
      return `${contact.theSingular} של ההצעה ${byGender(contact, "הוחלף", "הוחלפה")} במיזוג רשומות כפולות; הפטור מאישור עבר לרשומה שנשארה`;
    }
    if (changes.kind === "company") return "החברה של ההצעה הוחלפה במיזוג רשומות כפולות; הפטור מאישור עבר לרשומה שנשארה";
    return "הלקוח של ההצעה הוחלף במיזוג רשומות כפולות";
  }
  if (action === "email_attachments") return emailAttachmentsNote(changes);
  if (action === "retention_policy") return retentionPolicyNote(changes);
  if (action === "retention_purge" && typeof changes.count === "number") {
    // in the business's own words (FLD-10)
    const lead = terms.lead;
    return changes.count === 1 ? `המדיניות מחקה ${lead.singular} ${byGender(lead, "אחד", "אחת")}` : `המדיניות מחקה ${changes.count} ${lead.plural}`;
  }
  // owner (815) ב: how many AI values a cleanup removed from a sensitive field
  if (action === "ai_values_cleared" && typeof changes.count === "number") {
    return changes.count === 1 ? "נוקה ערך אחד שנכתב ב-AI" : `נוקו ${changes.count} ערכים שנכתבו ב-AI`;
  }
  if (action === "person_erase" && typeof changes.reason === "string" && changes.reason.trim() !== "") {
    return `סיבה: ${changes.reason.trim()}`;
  }
  return null;
}

/** PRV-01: what a change of the retention policy did ("הופעלה: 12 חודשים", "כובתה", "שונתה מ-12 ל-18 חודשים"). */
function retentionPolicyNote(changes: { [key: string]: Json | undefined }): string | null {
  const months = typeof changes.months === "number" ? changes.months : null;
  const before = typeof changes.previous_months === "number" ? changes.previous_months : null;
  if (changes.enabled === false) return "המדיניות כובתה";
  if (changes.enabled !== true || months === null) return null;
  if (changes.previous_enabled === true && before !== null && before !== months) return `מספר החודשים שונה מ-${before} ל-${months}`;
  return `המדיניות הופעלה: ${months} חודשים בלי קשר`;
}

/** EML-02 (198) ב: the files an email from the record card carried, record files first, then content-library files. */
function emailAttachmentsNote(changes: { [key: string]: Json | undefined }): string | null {
  const names = (list: Json | undefined): string[] =>
    Array.isArray(list)
      ? list.flatMap((file) =>
          file && typeof file === "object" && !Array.isArray(file) && typeof file.name === "string" && file.name !== "" ? [`"${file.name}"`] : [],
        )
      : [];
  const record = names(changes.files);
  const library = names(changes.library_files);
  const parts = [
    record.length > 0 ? `מהרשומה: ${record.join(", ")}` : null,
    library.length > 0 ? `מספריית התוכן: ${library.join(", ")}` : null,
  ].filter((part): part is string => part !== null);
  return parts.length > 0 ? `צורפו ${parts.join("; ")}` : null;
}

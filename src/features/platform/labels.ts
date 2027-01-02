import type { PlatformRole } from "@/lib/database.types";

export const PLATFORM_ROLE_LABELS: Record<PlatformRole, string> = {
  owner: "בעלים",
  support: "תמיכה",
  finance: "כספים",
  readonly: "קריאה בלבד",
};

export const ORG_STATUS_LABELS: Record<string, string> = {
  trial: "ניסיון",
  active: "פעיל",
  past_due: "חיוב נכשל",
  read_only: "קריאה בלבד",
  suspended: "מושעה",
  cancelled: "מבוטל",
};

export const ACTION_LABELS: Record<string, string> = {
  "subscription.update": "שינוי חבילה / מושבים / ניסיון",
  "subscription.overrides": "דריסת מגבלות ויכולות",
  "organization.status": "שינוי מצב ארגון",
  "plan.update": "עריכת חבילה",
  "staff.set": "שינוי בצוות הפלטפורמה",
  "support.open": "כניסת תמיכה לארגון",
  "user.mfa_reset": "איפוס אימות דו-שלבי למשתמש",
  "plan.availability": "שינוי מצב חבילה",
  "trial_end.switch": "הדלקה או כיבוי של המעבר בסוף הניסיון",
  "trial_end.read_only": "סוף ניסיון: מעבר לקריאה בלבד",
  "trial_end.closed": "סוף ניסיון: סגירת העסק",
  "trial_end.restored": "סוף ניסיון: העסק חזר לעבוד",
  "suspension_cancel.switch": "הדלקה או כיבוי של הביטול אחרי השעיה",
  "suspension.cancelled": "ביטול מנוי אחרי 90 יום בהשעיה",
  // BIL-11: deleting a business 90 days after its subscription ended (ADM-03's deletion)
  "subscription_end_deletion.switch": "הדלקה או כיבוי של מחיקת עסק אחרי סיום המנוי",
  "subscription_end_deletion.stop": "עצירת המחיקה של עסק אחרי סיום המנוי",
  "subscription_end_deletion.read": "צפייה בעסקים שמחכים למחיקה אחרי סיום המנוי",
  "subscription_end_deletion.failed": "מחיקת עסק אחרי סיום המנוי נכשלה",
  "subscription_end_deletion.gave_up": "מחיקת עסק אחרי סיום המנוי הפסיקה לנסות אחרי 3 כשלים",
  "org_deletion.done": "העסק נמחק",
  "suspended_lead_notices.switch": "הדלקה או כיבוי של התראות ליד חדש לעסק מושהה",
  "vat_rate.add": "הוספת שיעור מע\"מ",
  "vat_rate.update": "תיקון שיעור מע\"מ עתידי",
  "vat_rate.remove": "הסרת שיעור מע\"מ עתידי",
  "qr_external.block": "כיבוי הקישורים החיצוניים בקודי QR",
  "landing_pages.block": "השבתת דפי הנחיתה של העסק",
  // CNS-11: the platform owner's hold on a business's sending to customers, and staff's read of the alert
  "sending_hold.set": "השעיית השליחה ללקוחות של העסק",
  "sending_hold.release": "החזרת השליחה ללקוחות של העסק",
  "consents.alerts_read": "צפייה בהתראת שיעורי הסרה ותלונות",
  // SMS-06: a prepaid SMS pack loaded by hand
  "sms.grant": "טעינת חבילת SMS",
  // BIL-03/04/07: Mexuz's billing of a business
  "billing.read": "צפייה בחיובי מנוי של עסק",
  "billing.unrecorded_read": "צפייה בחיובים שבבדיקה",
  "billing.close": "סגירת חיוב מנוי אחרי בדיקה מול ספק הסליקה",
  "billing.webhook_unknown": "אירוע מספק הסליקה שלא נמצאה לו בקשה",
  "billing.our_failure": "חיוב מנוי לא בוצע בגלל תקלה אצלנו",
  "billing.method_unbound": "שמירת אמצעי תשלום נדחתה (אין קשירה מהשרת)",
  "billing.resume": "חידוש ניסיונות החיוב אחרי תקלה אצלנו",
  "billing.our_failure_alarm": "התראה: שלושה ימים קלנדריים של תקלה אצלנו בחידוש מנוי",
  "billing.seats_over_max": "חידוש מנוי עם יותר משתמשים מהמותר בחבילה",
  "billing.read_only": "העסק עבר לקריאה בלבד אחרי חידוש שלא עבר",
  "billing.reopened": "העסק נפתח אחרי תשלום",
  // BIL-10: the owner's cancel, its automatic steps and when they stopped
  "billing.cancel_read_only": "המנוי בוטל: העסק עבר לקריאה בלבד בסוף התקופה ששולמה",
  "billing.cancel_closed": "המנוי בוטל: הגישה לעסק נסגרה אחרי 30 יום של קריאה בלבד",
  "billing.cancel_stopped": "ביטול המנוי נעצר: הצוות טיפל בעסק ידנית",
  "billing.cancel_failed": "צעד אוטומטי בביטול מנוי נכשל",
  "billing.cancel_gave_up": "ביטול מנוי נעצר אחרי שלושה כישלונות",
  // BIL-09 (owner (511) א): suspended 30 days after billing made the business read-only
  "billing.unpaid_suspended": "הגישה לעסק נסגרה: 30 יום בקריאה בלבד אחרי חידוש שלא עבר",
  "billing.unpaid_suspension_failed": "צעד אוטומטי בסגירת עסק שלא שילם נכשל",
  "billing.unpaid_suspension_gave_up": "סגירת עסק שלא שילם נעצרה אחרי שלושה כישלונות",
  // SMS-04 / BIL-13 (owner (510) א): an SMS pack the owner bought
  "sms.purchase": "רכישת חבילת SMS",
  // WA-06 (owner (751) א): the WhatsApp wallet
  "whatsapp.purchase": "טעינת ארנק WhatsApp בתשלום",
  "whatsapp.grant": "טעינת ארנק WhatsApp ידנית",
  "whatsapp.price": "שינוי מחיר הודעת WhatsApp",
  "whatsapp.packs": "שינוי סכומי הטעינה של ארנק WhatsApp",
  // ADM-02: the billing screen
  "billing.requests_read": "צפייה ברשימת חיובי המנוי",
  "billing.invoices_read": "צפייה ברשימת החשבוניות של Mexuz",
  "billing.businesses_read": "צפייה במצב החיוב של העסקים",
  // RVW-124: a business's caps on new invoice issue requests
  "invoice_issue.cap": "מכסת בקשות להפקת מסמכים",
  "qr_external.unblock": "החזרת הקישורים החיצוניים בקודי QR",
  "landing_pages.unblock": "החזרת דפי הנחיתה של העסק",
  // ADM-04
  "banner.add": "הודעת מערכת חדשה",
  "banner.end": "הסרת הודעת מערכת",
  // TRU-01
  "roadmap.add": "פריט חדש במפת הדרכים",
  "roadmap.update": "עדכון פריט במפת הדרכים",
  // ADM-07
  "unit_price.set": "שינוי מחיר יחידה לחישוב עלויות",
  "meta_cost.checked": "סימון בדיקה רבעונית של עלות Meta ל-WhatsApp",
  "costs.read": "צפייה בעלויות מול תשלום",
  // ADM-05
  "support_request.status": "שינוי מצב של פנייה לתמיכה",
  "support_request.note": "הערה פנימית בפנייה לתמיכה",
  // owner's answer (50): reading a request without a support session, logged once per request and staff member
  "support_request.read": "קריאת פנייה לתמיכה",
};

/** How support checked who is asking before a two-step verification reset (platform_reset_mfa). */
export const IDENTITY_CHECKS: Record<string, string> = {
  org_admin_confirmed: "בעל העסק או מנהל מערכת בעסק אישר בכתב שהבקשה מהמשתמש, אחרי שדיבר איתו",
  account_email_and_details: "הבקשה הגיעה מכתובת האימייל של החשבון, והמשתמש ענה נכון על פרטים מהחשבון",
  video_id: "שיחת וידאו עם תעודה מזהה, ששמה תואם לשם בחשבון",
};

/** Mirrors app.require_platform(): owner passes everywhere. */
export function canDo(role: PlatformRole, allowed: PlatformRole[]): boolean {
  return role === "owner" || allowed.includes(role);
}

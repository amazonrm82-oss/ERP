import { MENTION_MAX } from "@/features/mentions/token";
import { VARIANT_PROBLEM_MESSAGES } from "@/features/whatsapp/variants";
import { formatMoney } from "@/lib/format";
import { SUPPORT_LINE } from "@/lib/support-phone";

/** SPD-04, owner (282) ב: an instant reply that holds a price, a percent discount or a marketing word is not saved. */
export const INSTANT_REPLY_OFFER =
  "התבנית לא תישמר: במענה מיידי אין מחיר, אחוז הנחה או מילים שיווקיות (כמו מחיר, במבצע, הנחה של, חינם, הטבה, רק היום). הורידו אותם מהנוסח ושמרו שוב.";
/** SPD-04, owner (282) ב: an instant reply that holds an external link is not saved. */
export const INSTANT_REPLY_LINK = "התבנית לא תישמר: במענה מיידי אין קישור חיצוני. אפשר לכתוב רק את האתר והאימייל של העסק.";
/** SPD-04 review: the system's instant reply templates keep their channel and message type. */
export const INSTANT_REPLY_KIND = "בתבנית המענה המיידי של המערכת אי אפשר לשנות ערוץ או סוג הודעה. אפשר לערוך את הנוסח, או להוסיף תבנית חדשה.";
/** SPD-04, owner (282) ב: the system's instant reply templates are edited or switched off, never deleted. */
export const INSTANT_REPLY_DELETE = "את תבנית המענה המיידי של המערכת אי אפשר למחוק. אפשר לערוך את הנוסח או לכבות אותה.";

// Maps Postgres / PostgREST / Supabase Auth errors to short Hebrew messages.
// Raw database messages are never shown to the user.

type ErrorLike = {
  code?: string | null;
  message?: string | null;
  hint?: string | null;
  status?: number | null;
  name?: string | null;
  // PostgREST calls Postgres' DETAIL "details"; node-postgres calls it "detail"
  details?: string | null;
  detail?: string | null;
};

export const GENERIC_ERROR = "משהו השתבש. נסו שוב בעוד רגע.";
/** MSG-02 (114) א: the business email (business details) takes Latin letters only; the form and the database say the same. */
export const BUSINESS_EMAIL_LATIN = "את כתובת האימייל של העסק כותבים באותיות לועזיות בלבד.";
// Turnstile (owner (275) א, FXS-12): the two texts live in src/features/auth/turnstile.ts, so the verifier (and the landing
// page that asks it for the site key, RVW-99) need not import this file
export { CAPTCHA_FAILED, CAPTCHA_UNAVAILABLE } from "@/features/auth/turnstile";
export const NETWORK_ERROR = "אין חיבור לשרת כרגע. בדקו את החיבור לאינטרנט ונסו שוב.";
export const NO_PERMISSION = "אין לכם הרשאה לבצע את הפעולה הזו. אם צריך, בקשו מבעלי העסק או ממנהל מערכת.";
export const NOT_FOUND = "הרשומה לא נמצאה. ייתכן שנמחקה או שאין לכם גישה אליה. רעננו את הדף ונסו שוב.";
export const SESSION_EXPIRED = "החיבור פג. התחברו מחדש כדי להמשיך.";
// RVW-13: functions on a user's own data (notification settings, devices, the
// signed agreement, backup codes) refuse a session that has not passed the
// second step (app.session_verified(): 42501, hint mfa:aal2_required).
export const SECOND_STEP_HINT = "mfa:aal2_required";
export const SECOND_STEP_REQUIRED = "כדי לשנות את זה צריך קודם להשלים את האימות הדו-שלבי בכניסה הזו.";

/** True when the database refused because this session has not passed the second step. */
export function needsSecondStep(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const e = error as ErrorLike;
  return e.code === "42501" && (e.hint ?? "").trim() === SECOND_STEP_HINT;
}

// An UPDATE that RLS filters out succeeds with zero rows, so "nothing changed"
// means either "not found" or "not allowed"; the database does not say which.
export const NOT_FOUND_OR_FORBIDDEN = "לא ניתן לעדכן את הרשומה. ייתכן שנמחקה או שאין לכם הרשאה לערוך אותה. רעננו את הדף ונסו שוב.";

// TAX-03: no VAT rate is known for a document's date (before the first row of public.vat_rates)
export const VAT_BEFORE_TABLE = 'תאריך המסמך מוקדם מכל שיעורי המע"מ שבמערכת, ולכן אי אפשר לחשב לו מע"מ. בחרו תאריך מאוחר יותר.';

// ADM-01: a VAT rate is set only from a day after today; one whose day has begun is locked
export const VAT_RATE_FUTURE_ONLY = 'שיעור מע"מ שכבר התחיל נעול. בחרו תאריך התחלה שאחרי היום.';

// ADM-01: a subprocessor already in force is locked; it is ended from a future day
export const SUBPROCESSOR_IN_FORCE = "קבלן משנה שכבר בתוקף נעול. קבעו לו תאריך סיום עתידי, או השלימו מיקום ואתר שחסרים.";
// ADM-01: the DPA promises customers 14 days of notice
export const SUBPROCESSOR_NOTICE = "קבלן משנה חדש נכנס לתוקף לפחות 14 יום אחרי היום, כדי שהלקוחות יקבלו הודעה מראש. בחרו תאריך התחלה מאוחר יותר.";

const LIMIT_MESSAGES: Record<string, string> = {
  // FXS-09: sign_agreement() accepts only the registered texts of a version; for the app this happens only while a
  // deploy and its migration are out of step, so the message asks to try again soon
  "agreement:changed": `לא ניתן לחתום כרגע על ההסכם. נסו שוב בעוד כמה דקות, ואם זה חוזר פנו לתמיכה: ${SUPPORT_LINE}.`,
  "limit:max_records": "הגעתם למספר הרשומות המרבי בחבילה. אפשר לפנות מקום, או לבקש מבעלי העסק חבילה גדולה יותר. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "limit:max_users": "הגעתם למספר המשתמשים המרבי בחבילה. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "limit:seats": "כל המושבים שנרכשו תפוסים. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "limit:max_pipelines": "הגעתם למספר תהליכי המכירה המרבי בחבילה. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "limit:max_custom_fields_per_object": "הגעתם למספר השדות המותאמים המרבי בחבילה. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "limit:owned_organizations": "אפשר להיות הבעלים של עד 5 עסקים. כדי לפתוח עסק נוסף, העבירו את הבעלות באחד העסקים למשתמש אחר.",
  "limit:max_forms": "הגעתם למספר הטפסים המרבי בחבילה. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "feature:api": "חיבור webhook אינו כלול בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "limit:max_active_automations": "הגעתם למספר האוטומציות הפעילות המרבי בחבילה. אפשר לכבות אוטומציה אחרת. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "feature:view_seats": "מושבי צפייה אינם כלולים בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "limit:storage_gb": "נגמר נפח האחסון בחבילה. אפשר למחוק קבצים ישנים. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  // REC-07 (trigger files_links_check)
  "file:note": "אפשר לצרף קובץ רק להערה שכתבתם, באותה רשומה. צרפו אותו להערה משלכם, או לרשומה עצמה.",
  "file:version": "גרסה חדשה של קובץ שייכת לאותה רשומה ולאותה הערה כמו הקובץ הקודם. העלו אותה מהקובץ הקודם עצמו.",
  "file:version_taken": "מישהו כבר העלה גרסה חדשה של הקובץ הזה. רעננו את הדף והעלו מעל הגרסה האחרונה.",
  "file:pending_max": "יותר מדי קבצים עדיין בהעלאה. חכו כמה דקות ונסו שוב.",
  "file:document_type": "למסמך או לתשלום אפשר לצרף רק PDF או תמונה. שמרו את הקובץ כ-PDF או כתמונה ונסו שוב.",
  // FLD-06 part B (migration field_types_part_b)
  "file:field": "הקובץ שייך לשדה מסוג קובץ. החליפו או הסירו אותו מהשדה עצמו, ברשומה שמותר לכם לערוך.",
  "custom_field:type_locked": "אי אפשר לשנות את הסוג של שדה קישור לרשומה או שדה קובץ, ולא את סוג הרשומה שהקישור מצביע עליה. אפשר להוסיף שדה חדש.",
  "custom_field:automation": "אוטומציה לא מעדכנת שדה של קישור לרשומה או של קובץ. בחרו שדה אחר לשלב הזה.",
  "file:kept": "קובץ של מסמך או של תשלום לא נמחק. אפשר להעלות גרסה חדשה (הקודמת נשמרת), או לבטל את המסמך או התשלום עם סיבה.",
  // wave 2 plan keys (migration wave2_plan_keys; src/lib/plan-keys.ts)
  "feature:products": "קטלוג המוצרים אינו כלול בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "feature:price_lists": "מחירונים אינם כלולים בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "feature:discounts": "הנחות אינן כלולות בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "feature:quotes": "הצעות מחיר אינן כלולות בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  // DOC-01: recording external documents
  "document:duplicate": "מסמך מהסוג הזה עם המספר הזה כבר רשום בעסק. בדקו את המספר.",
  // DOC-05 / DOC-07 (migration invoice_issue): issuing through the invoice provider
  // RVW-124, owner (452) ב: the caps on new invoice issue requests (the daily one is the owner's exact wording)
  "invoice_issue:rate": "פתחתם יותר מדי בקשות להפקת מסמכים בשעה האחרונה. נסו שוב בעוד שעה.",
  "invoice_issue:daily": "הגעתם למכסה היומית, פנו לתמיכה",
  "invoice_issue_cap:range": "כתבו מכסה בין 1 ל-10,000, או השאירו את השדה ריק לברירת המחדל.",
  "invoice:not_connected": "העסק לא מחובר לספק חשבוניות. בקשו מבעלי העסק או ממנהל המערכת להתחבר בהגדרות, בעמוד ספק החשבוניות.",
  "invoice:request": "הבקשה הזאת לא נמצאה. פתחו את עמוד ההפקה מחדש ונסו שוב.",
  "invoice:source": "הרשומה לא נמצאה, או שאין לכם הרשאה לראות אותה. בחרו עסקה, איש קשר, הצעה שאושרה או הזמנה ממוספרת.",
  "invoice:type": "את סוג המסמך הזה לא מפיקים כאן. בחרו חשבונית מס, חשבונית מס קבלה, קבלה או חשבון עסקה.",
  "invoice:date": "תאריך המסמך הוא היום או עד שנה אחורה. בחרו תאריך אחר.",
  "invoice:due_date": "מועד לתשלום יש רק בחשבונית מס ובחשבון עסקה, באותו יום או אחריו ועד שנה. תקנו את המועד או השאירו אותו ריק.",
  "invoice:lines": "בכל שורה צריך תיאור, כמות ומחיר תקינים, ובמסמך 1 עד 200 שורות. תקנו את השורות ונסו שוב.",
  "invoice:vat_unknown": 'המעמד של העסק במע"מ עוד לא נקבע. בחרו אותו בהגדרות "מע"מ ופרטים למסמכים".',
  "invoice:total": "סכום המסמך צריך להיות גדול מאפס. בדקו את המחירים בשורות.",
  "invoice:parent": "מסמך שייך לעסקה או לאיש קשר, ולהזמנה הזאת אין אף אחד מהם. הוסיפו להזמנה איש קשר או עסקה.",
  "invoice:provider": "ספק החשבוניות הזה לא זמין כרגע, ולא הופק מסמך. נסו שוב מאוחר יותר, או בקשו ממנהל המערכת לבדוק את החיבור בהגדרות.",
  "invoice:order_cancelled": "ההזמנה הזאת בוטלה, ולא מפיקים ממנה חשבונית או קבלה. בחרו את העסקה, את איש הקשר או הזמנה אחרת.",
  "invoice:busy": "הספק מטפל בבקשה הזאת ממש עכשיו. חכו דקה ונסו שוב.",
  "invoice:type_exempt": 'עסק שלא גובה מע"מ (עוסק פטור או עמותה) לא מפיק חשבונית מס או חשבונית מס קבלה. בחרו קבלה או חשבון עסקה.',
  // DOC-14 (migration invoice_credit): a credit invoice through the provider
  "invoice_credit:original": "את המסמך הזה לא מזכים דרך הספק. בחרו חשבונית מס או חשבונית מס קבלה פעילה שהופקה דרך ספק החשבוניות שהעסק מחובר אליו.",
  "invoice_credit:reason": "חסרה סיבת זיכוי, או שהיא ארוכה מ-500 תווים או כוללת תווים מיוחדים. כתבו סיבה קצרה בשורה אחת.",
  "invoice_credit:amount": "סכום הזיכוי צריך להיות גדול מאפס ולא יותר ממה שנשאר לזכות במסמך. בדקו את הסכום ונסו שוב.",
  "invoice_credit:check_admin": "בקשת זיכוי שאולי הופקה אצל הספק סוגרים כבדוקה רק בעלים או מנהל מערכת, כי היא שומרת את הסכום שלה. בקשו מהם לבדוק אצל הספק ולסגור אותה.",
  "invoice_credit:release": "משחררים רק בקשת זיכוי שהסתיימה, שהספק לא הפיק ושלא נרשם לה מסמך. זיכוי שהספק הפיק רשמו ידנית על המסמך המקורי, עם המספר שלו אצל הספק.",
  "invoice_credit:release_wait": "המערכת עדיין בודקת את הזיכוי אצל הספק. אפשר לשחרר אחרי שהבדיקה תסתיים.",
  "invoice_credit:hand_over": "סכום הזיכוי גדול ממה שנשאר לזכות במסמך המקורי, כולל זיכויים שממתינים לספק. בדקו את הסכום, או חכו שבקשות הזיכוי הפתוחות יסתיימו.",
  "invoice_credit:lines": 'במסמך הזה יש שורות פטורות ממע"מ ושורות חייבות, לכן זיכוי חלקי נעשה לפי שורות. בחרו את השורות לזיכוי, או זכו את כל המסמך.',
  "invoice_credit:nothing_left": "כל הסכום של המסמך כבר זוכה, או שבקשות זיכוי עליו עוד ממתינות לספק. בדקו את הבקשות הפתוחות בהגדרות, בעמוד ספק החשבוניות.",
  "document:parent": "מסמך נרשם על עסקה או על איש קשר. בחרו אחד מהם ונסו שוב.",
  "document:frozen": "מסמך שנרשם לא משתנה. אם נרשם בטעות, בטלו אותו עם סיבה ורשמו אותו מחדש.",
  "document:cancelled": "רישום שבוטל נשאר מבוטל. אם צריך, רשמו את המסמך מחדש.",
  "document:cancel_reason": "יש לכתוב למה הרישום מבוטל (עד 500 תווים).",
  // DOC-02: the document's details and lines
  "document:provider": "ספק החשבוניות נרשם רק כשהמסמך מגיע ממנו. רעננו את הדף ורשמו את המסמך שוב.",
  "document:source": "מסמך המקור הוא הצעת מחיר שאושרה, של אותו לקוח. בחרו הצעה כזו, או השאירו בלי מסמך מקור.",
  "document:original": "חשבונית זיכוי מתייחסת לחשבונית מס או לחשבונית מס/קבלה פעילה של אותו לקוח. בחרו חשבונית כזו.",
  "document_line:frozen": "שורות נרשמות יחד עם המסמך, ואחר כך לא משתנות. אם יש טעות, בטלו את המסמך עם סיבה ורשמו אותו מחדש.",
  "document_line:opening": "ליתרת פתיחה אין שורות. רשמו רק את הסכום והתאריך.",
  "document_lines:max": "במסמך יש עד 200 שורות. אחדו שורות, או רשמו את השאר במסמך נפרד.",
  "document_line:total": "ההנחה בשורה גדולה מסכום השורה. הקטינו את ההנחה או תקנו את המחיר.",
  "document_line:description": "לכל שורה צריך תיאור או מוצר. מלאו את השורות החסרות.",
  // GAP-12: the opening balance of an imported customer
  "document:opening_admin": "יתרת פתיחה רושמים, משנים ומבטלים רק בעלים ומנהלי מערכת. בקשו מאחד מהם לעשות את זה.",
  "document:opening_exists": "ללקוח כבר יש יתרת פתיחה בתוקף. כדי לשנות אותה, רשמו יתרה חדשה במקומה.",
  "document:opening_job": "יתרת פתיחה מייבוא נרשמת רק בייבוא אנשי קשר או חברות שאתם מריצים עכשיו. אפשר לרשום אותה ידנית בכרטיס של איש הקשר או החברה.",
  "document:opening_amount": "יתרת פתיחה היא חוב (סכום חיובי) או זכות (סכום שלילי), עם תאריך. מלאו סכום שאינו אפס ותאריך.",
  // GAP-12 follow-up (owner, 27 October 2026, answer (1) ג): a balance with allocations is not replaced
  "opening_balance:allocated":
    "אי אפשר להחליף את יתרת הפתיחה כי יש לה תשלומים או קיזוזים משויכים. קודם בטלו את השיוכים ביד, ואז רשמו את היתרה החדשה.",
  "document:opening_balance": "יתרת פתיחה לא שייכת להזמנה או לעסקה. רשמו אותה בכרטיס של איש הקשר או החברה.",
  "feature:orders": "מודול ההזמנות אינו כלול בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "feature:documents": "רישום מסמכים אינו כלול בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  // PAY-01, PAY-06: recording payments
  "payment:parent": "תשלום נרשם על עסקה או על איש קשר. בחרו אחד מהם ונסו שוב.",
  "payment:status": "תשלום חדש נרשם במצב \"נרשם\" או \"אושר\". בחרו אחד מהם.",
  "payment:frozen": "תשלום נשאר על העסקה ואיש הקשר שעליהם נרשם. אם נרשם על הלקוח הלא נכון, בטלו אותו עם סיבה ורשמו אותו מחדש.",
  "payment:correction": "תיקון של תשלום, ביטול שלו וסימון שהוחזר, רק לבעלים ולמנהלי מערכת. בקשו מאחד מהם לעשות את זה.",
  "payment:cancelled": "תשלום שבוטל נשאר מבוטל, ואי אפשר לשנות בו דבר. אם צריך, רשמו תשלום חדש.",
  "payment:cancel_reason": "יש לכתוב למה התשלום מבוטל (עד 500 תווים).",
  "payment:allocated": "לתשלום הזה כבר משויך סכום גדול יותר. בטלו קודם שיוכים, ואז תקנו את הסכום.",
  // PAY-08: refunds
  "payment:has_refunds": "לתשלום הזה יש החזרים. כדי לבטל אותו, לסמן שנכשל או לשנות את מצב הצ'ק, בטלו קודם את ההחזרים.",
  "payment:refunded_amount": "הסכום החדש קטן ממה שכבר הוחזר מהתשלום. הזינו סכום גדול יותר, או בטלו קודם את ההחזר.",
  "refund:over": "סכום ההחזר גדול ממה שנשאר בתשלום אחרי ההחזרים הקודמים. הקטינו את סכום ההחזר.",
  "refund:payment_state": "אפשר להחזיר רק תשלום במצב \"נרשם\" או \"אושר\". בדקו את מצב התשלום.",
  "refund:date": "תאריך ההחזר לא יכול להיות לפני תאריך התשלום. בחרו תאריך מאוחר יותר.",
  "refund:credit_document": "אפשר לקשר רק חשבונית זיכוי רשומה של אותו לקוח. בחרו חשבונית אחרת, או השאירו בלי.",
  // LNK-02: payment links
  "payment_link:source": "קישור תשלום נוצר מאחד מאלה בלבד: הצעה, הזמנה, מסמך פתוח או איש קשר. צרו אותו מהכרטיס של אחד מהם.",
  // LNK-04 review (9): a payment through the link needs the customer's deal or contact
  "payment_link:no_customer": "אי אפשר ליצור קישור תשלום כאן: ההזמנה או המסמך לא מקושרים לעסקה או לאיש קשר, אז לא יהיה איפה לרשום את התשלום. קשרו אותם לאיש קשר וצרו את הקישור שוב.",
  "payment_link:source_state": "אי אפשר ליצור קישור תשלום כאן: ההצעה, ההזמנה או המסמך כבר לא פתוחים לתשלום (טיוטה, בוטל, פג תוקף או שולם).",
  "payment_link:over": "הסכום גדול ממה שנשאר לתשלום, אחרי קישורי התשלום שכבר ממתינים כאן. הקטינו את הסכום או בטלו קישור ממתין.",
  "payment_link:partial": "חלק מהכסף של המסמך הזה (מסמך קשור או תשלום) לא גלוי לכם, אז אי אפשר ליצור לו קישור תשלום. בקשו מבעלי העסק או ממנהל מערכת.",
  "payment_link:provider": "ספק הסליקה לדוגמה כבוי כאן. אפשר ליצור קישורי תשלום רק אחרי שמחברים ספק סליקה.",
  "payment_link:expires": "היום האחרון לתשלום הוא מהיום ועד 90 יום קדימה. בחרו יום אחר.",
  "payment_link:max": "יש כבר 20 קישורי תשלום ממתינים כאן. בטלו קישור שלא צריך ונסו שוב.",
  "payment_link:frozen": "קישור תשלום לא משנים. אם צריך סכום או תאריך אחרים, בטלו אותו וצרו קישור חדש.",
  // LNK-07: a refund through the provider is only for a payment that came from a payment link
  // LNK-07 review (3, 4): a refund the provider made is not cancelled by hand; only an unclear request is closed
  "refund:provider_made": "את ההחזר הזה ביצע ספק הסליקה, ולכן לא מבטלים אותו כאן. אם הכסף חזר ללקוח בטעות, בדקו זאת מול ספק הסליקה.",
  "payment_link_refund:recorded": "ההחזר הזה כבר נרשם בכרטיס התשלום עם המספר של ספק הסליקה. בדקו את רשימת ההחזרים, וסמנו את הבקשה \"לא בוצע\" כדי לסגור אותה.",
  "payment:refund_request_open": "יש החזר דרך ספק הסליקה שעוד פתוח על התשלום הזה. חכו לתשובת הספק, או סמנו את הבקשה בכרטיס התשלום, ורק אז שנו את התשלום.",
  "payment_link_refund:closed": "בקשת ההחזר כבר נסגרה, או שאינה ממתינה לבדיקה. רעננו את הדף.",
  "payment_link_refund:not_link": "החזר דרך ספק הסליקה אפשרי רק לתשלום ששולם בקישור תשלום. לתשלום אחר רשמו החזר רגיל.",
  "payment_link:closed": "הקישור כבר לא ממתין לתשלום: הוא שולם, נכשל, פג תוקף או בוטל. אם צריך, צרו קישור חדש.",
  "refund:cancel_reason": "יש לכתוב למה ההחזר מבוטל (עד 500 תווים).",
  "refund:frozen": "החזר לא משנים. אם נרשם בטעות, בטלו אותו עם סיבה ורשמו החזר חדש.",
  "refund:cancelled": "החזר שבוטל נשאר מבוטל. אם צריך, רשמו החזר חדש.",
  "ledger:period": "יש לבחור תקופה: תאריך התחלה ותאריך סיום, וההתחלה לפני הסיום.",
  "allocation:doc_type": "רק חשבונית מס, חשבון עסקה או יתרת פתיחה של חוב מקבלים שיוך של תשלום. בחרו מסמך מאחד הסוגים האלה.",
  "allocation:payment_state": "רק תשלום במצב \"נרשם\" או \"אושר\" משויך למסמך. בדקו את מצב התשלום.",
  "allocation:document_state": "מסמך שבוטל לא מקבל שיוך של תשלום. בחרו מסמך פעיל.",
  "allocation:transferred": "חשבון העסקה הזה הוחלף בחשבונית מס. שייכו את התשלום לחשבונית.",
  "allocation:customer": "תשלום משויך רק למסמך של אותו לקוח: אותה עסקה, אותו איש קשר או אותה חברה. בחרו מסמך של הלקוח הזה.",
  "allocation:payment_over": "הסכום גבוה ממה שנשאר בתשלום לשיוך. הקטינו את הסכום.",
  "allocation:document_over": "הסכום גבוה מהיתרה של המסמך. הקטינו את הסכום.",
  "allocation:fixed": "שיוך נשאר על התשלום והמסמך שלו. בטלו אותו ושייכו מחדש.",
  "allocation:closed": "שיוך שבוטל או שוחרר כבר לא משתנה. אפשר ליצור שיוך חדש.",
  "allocation:admin": "שינוי סכום של שיוך וביטול שלו, רק לבעלים ולמנהלי מערכת. בקשו מאחד מהם לעשות את זה.",
  // GAP-12: offsetting an opening credit
  "credit_allocation:credit": "רק יתרת פתיחה של זכות (סכום שלילי) שבתוקף מקוזזת מול מסמך. בחרו יתרת זכות פעילה.",
  "credit_allocation:over": "הסכום גבוה ממה שנשאר ביתרת הזכות לקיזוז. הקטינו את הסכום.",
  "credit:max": "סכום הקיזוז מיתרת הזכות צריך להיות גדול מאפס. הזינו סכום חיובי.",
  "payment:advance_link": "מקדמה מקושרת רק להצעה שנשלחה או להזמנה ממוספרת של אותו לקוח, שלא בוטלו. בחרו הצעה או הזמנה אחרת, או השאירו את המקדמה בלי קישור.",
  "document:due_date": "מועד תשלום נקבע רק בחשבונית מס, בחשבון עסקה או ביתרת פתיחה של חוב, פעילים, ולא לפני תאריך המסמך. בדקו את סוג המסמך ואת התאריך.",
  "document:proforma": "חשבונית מס פעילה מחליפה חשבון עסקה פעיל אחד של אותו לקוח, פעם אחת, וחשבון עסקה מוחלף בחשבונית אחת בלבד. בחרו חשבון עסקה אחר, או השאירו בלי.",
  // GAP-08: the quick sale
  "quick_sale:invalid": "פרטי המכירה חסרים או לא תקינים. בדקו את הלקוח, הפריטים והתשלום.",
  "quick_sale:cannot": "אין לכם הרשאה למכירה מהירה כאן. בקשו מבעלי העסק הרשאה לרישום תשלומים.",
  "quick_sale:contact": "הלקוח שנבחר לא נמצא, או שהוא בסל המחזור. בחרו לקוח אחר.",
  "quick_sale:no_pipeline": "אין בעסק תהליך מכירה. הוסיפו תהליך מכירה ב\"הגדרות > תהליכי מכירה\".",
  "quick_sale:no_won_stage": "בתהליך המכירה הראשי אין שלב \"נסגר בהצלחה\". הוסיפו שלב כזה ב\"הגדרות > תהליכי מכירה\".",
  "quick_sale:product": "אחד הפריטים כבר לא פעיל בקטלוג. הסירו אותו ובחרו שוב.",
  "quick_sale:recurring": "מכירה מהירה היא חיוב אחד. הסירו את המוצר בחיוב החוזר, ומכרו אותו דרך עסקה.",
  "quick_sale:vat_unknown": "עוד לא נקבע המעמד של העסק במע\"מ. בעלי העסק קובעים אותו ב\"הגדרות > מע\"מ ופרטים למסמכים\".",
  "quick_sale:zero": "סכום המכירה צריך להיות גדול מאפס. הוסיפו פריט עם מחיר.",
  "quick_sale:price": "המחיר של אחד הפריטים השתנה (מחיר המוצר או המחירון של הלקוח). בדקו את הסכום החדש ונסו שוב.",
  "quick_sale:cheques_total": "סכומי הצ'קים צריכים להסתכם בדיוק בסכום לתשלום. תקנו את הסכומים.",
  "quick_sale:total_changed": "המחיר השתנה בזמן שמילאתם את המכירה. בדקו את הסכום החדש ונסו שוב.",
  "cheque:fields": "בצ'ק יש למלא מספר, בנק, סניף (או שם הבנק אם הוא בחו\"ל), תאריך פירעון ומצב.",
  "cheque:bank": "יש לבחור בנק מהרשימה, או \"אחר\" לבנק בחו\"ל.",
  "cheque:branch": "מספר הסניף הוא 3 ספרות. תקנו את מספר הסניף.",
  "cheque:status": "מצב של תשלום בצ'ק נקבע לפי מצב הצ'ק. שנו את מצב הצ'ק.",
  "cheque:bounced": "החזרת צ'ק ממצב \"חזר\" רק לבעלים ולמנהלי מערכת. בקשו מאחד מהם לעשות את זה.",
  "cheque:reason": "יש לכתוב למה הצ'ק חוזר ממצב \"חזר\" (עד 500 תווים).",
  "cheque:refunded": "צ'ק של תשלום שהוחזר נשאר כפי שהוא. אם ההחזר נרשם בטעות, בטלו קודם את ההחזר ואז שנו את הצ'ק.",
  "feature:payments": "רישום תשלומים אינו כלול בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "feature:balances": "כרטסת הלקוח אינה כלולה בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  // COL-05
  "customer_hold:exists": "הלקוח כבר מסומן \"לא למכור עד הסדרת חוב\". רעננו את הדף כדי לראות את הסימון.",
  "customer_hold:frozen": "סימון שנשמר לא משתנה. אפשר להסיר אותו ולסמן מחדש עם סיבה אחרת.",
  "customer_hold:lifted": "סימון שהוסר נשאר מוסר. אפשר לסמן מחדש.",
  // COL-03
  "payment_promise:document": "הבטחת תשלום נרשמת על חשבונית מס, חשבון עסקה או יתרת חוב פעילים. בחרו מסמך פעיל.",
  "payment_promise:date": "תאריך ההבטחה הוא מהיום ועד שנה קדימה. בחרו תאריך בטווח הזה.",
  "payment_promise:fixed": "הבטחת תשלום נשארת על המסמך או הלקוח שלה. כדי להעביר אותה, מחקו אותה ורשמו הבטחה חדשה.",
  "payment_promise:customer": "ללקוח ששייך לחברה רושמים את ההבטחה על החברה. פתחו את כרטיס החברה ורשמו אותה שם.",
  "payment_promise:nothing_open": "אין ללקוח מסמכים פתוחים, ולכן אין על מה לרשום הבטחה. אפשר לרשום הבטחה כשיש ללקוח חשבונית מס, חשבון עסקה או יתרת חוב פתוחים.",
  "feature:collection": "מסך הגבייה אינו כלול בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "feature:money_waiting": "המסך \"כסף שמחכה\" אינו כלול בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "feature:money_waiting_actions": "בחבילה הנוכחית המסך \"כסף שמחכה\" הוא לקריאה בלבד. את הפעולות אפשר לעשות מדף הרשומה. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "feature:consents": "ניהול הסכמות לדיוור אינו כלול בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "feature:segments": "סגמנטים אינם כלולים בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "feature:goals": "יעדים ותחזית אינם כלולים בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "feature:granular_permissions": "הרשאות נקודתיות אינן כלולות בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "feature:booking_page": "דף קביעת תור אינו כלול בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "feature:prefill_links": "טופס השלמת פרטים אינו כלול בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "feature:quote_reminders": "תזכורות אוטומטיות על הצעות מחיר אינן כלולות בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "feature:daily_digest": "הסיכום היומי במייל אינו כלול בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "feature:public_page": "דף עסק ציבורי אינו כלול בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "feature:business_card": "כרטיס ביקור דיגיטלי אינו כלול בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "feature:qr_codes": "קודי QR אינם כלולים בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "feature:meta_leads": "קבלת לידים מפייסבוק ומאינסטגרם אינה כלולה בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "feature:meeting_reminders": "אישור ותזכורות פגישה ללקוחות אינם כלולים בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "feature:site_widget": "הכפתור הצף לאתר אינו כלול בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "feature:retention": "מדיניות שמירת מידע אינה כלולה בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "limit:max_products": "הגעתם למספר המוצרים המרבי בחבילה. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "limit:max_price_lists": "הגעתם למספר המחירונים המרבי בחבילה. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "limit:max_quote_templates": "הגעתם למספר תבניות ההצעה המרבי בחבילה. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "limit:max_booking_pages": "הגעתם למספר דפי קביעת התור המרבי בחבילה. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "limit:max_segments": "הגעתם למספר הסגמנטים המרבי בחבילה. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "limit:max_quotes_per_month": "הגעתם למספר הצעות המחיר שאפשר לשלוח החודש בחבילה הנוכחית. ההצעה נשמרה כטיוטה ואפשר לשלוח אותה בחודש הבא. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "limit:max_signatures_per_month": "הגעתם למספר המסמכים לחתימה בחודש שהחבילה מאפשרת. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "limit:max_qr_codes": "הגעתם למספר קודי ה-QR המרבי בחבילה. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  // per use; order, report and export PDFs (quote PDFs are not counted, owner (337) א)
  "limit:max_pdf_per_month": `הגעתם למכסת קובצי ה-PDF החודשית (הזמנות, דוחות וייצוא). קובצי PDF של הצעות מחיר לא נספרים. לפרטים פנו לתמיכה: ${SUPPORT_LINE}.`,
  "rate:pdf": "הופקו הרבה קובצי PDF בדקה האחרונה. נסו שוב בעוד דקה.",
  // per use; emails a business sends to its own customers (wave 3 provider layer)
  // SMS (owner (210) ב): every SMS to a customer a month; over it they wait for the next month or a bigger plan
  "limit:max_sms_per_month": `הגעתם למכסת הודעות ה-SMS של החבילה לחודש. הודעות SMS נוספות מחכות עד החודש הבא או עד שהחבילה תוגדל. לפרטים פנו לתמיכה: ${SUPPORT_LINE}.`,
  "limit:max_customer_emails_per_month": `הגעתם למכסת האימיילים ללקוחות לחודש. אפשר לשלוח את ההודעה כקישור (WhatsApp או העתקה). לפרטים פנו לתמיכה: ${SUPPORT_LINE}.`,
  "limit:max_customer_emails_per_day": `הגעתם למכסת האימיילים ללקוחות להיום. אפשר לשלוח את ההודעה כקישור (WhatsApp או העתקה). לפרטים פנו לתמיכה: ${SUPPORT_LINE}.`,
  // owner's pricing of 13 October 2026 (migration plan_pricing)
  "feature:payment_links": "קישורי תשלום אינם כלולים בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "feature:instant_reply": "מענה מיידי ללקוח אינו כלול בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "feature:auto_reassign": "העברה אוטומטית של ליד לנציג הבא אינה כלולה בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "feature:lead_distribution": "חלוקת לידים לפי משקל, לפי עומס ולפי כללים אינה כלולה בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "feature:dashboards": "דשבורדים אינם כלולים בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "feature:goals_per_rep": "יעד לכל נציג ולכל צוות אינו כלול בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "feature:booking_team_pages": "דפי קביעת תור לצוות אינם כלולים בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "limit:max_booking_pages_per_user": "הגעתם למספר דפי קביעת התור המרבי למשתמש בחבילה. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "limit:max_custom_reports": "הגעתם למספר הדוחות המותאמים המרבי בחבילה. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "limit:max_custom_objects": "הגעתם למספר האובייקטים המותאמים המרבי בחבילה. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "limit:max_teams": "הגעתם למספר הצוותים המרבי בחבילה. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "limit:max_whatsapp_numbers": "הגעתם למספר מספרי ה-WhatsApp המחוברים המרבי בחבילה. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "limit:view_seats_per_paid_seat": "הגעתם למספר מושבי הצפייה שהחבילה מאפשרת לפי מספר המושבים בתשלום. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "limit:max_site_widgets": "הגעתם למספר הכפתורים הצפים לאתר המרבי בחבילה. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "limit:max_business_cards_per_user": "לכל משתמש יש כרטיס ביקור אחד. ערכו את הכרטיס הקיים.",
  "limit:max_booking_team_pages": `הגעתם למספר דפי קביעת התור הצוותיים בחבילה. לפרטים פנו לתמיכה: ${SUPPORT_LINE}.`,
  "limit:ai_credits_per_month": "נגמרו קרדיטי ה-AI של החודש. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "limit:ai_credits_per_user_per_month": "נגמרו קרדיטי ה-AI של החודש. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  // hidden plans cannot be chosen (migration hide_free_plan)
  "plan:hidden": "החבילה הזו לא זמינה יותר לבחירה. בחרו חבילה אחרת.",
  "plan:not_available": "החבילה הזו תיפתח בקרוב. בינתיים בחרו חבילה אחרת.",
  // not limits, but raised the same way (migrations 0026, 0027)
  "erase:exists": "הרשומה עדיין קיימת. קודם העבירו אותה לסל המחזור, ואז מחקו אותה משם לצמיתות.",
  // PRM-01 (migration member_permissions)
  "permissions:role": "הרשאות נוספות ניתנות רק למנהלי צוות ולעובדים פעילים (לבעלים ולמנהלי מערכת יש את כולן ממילא). כדי לתת הרשאות למשתמש אחר, שנו קודם את התפקיד או המצב שלו.",
  "permissions:invalid": "אחת ההרשאות אינה מוכרת. רעננו את הדף ונסו שוב.",
  "permissions:not_built": "אחת ההרשאות עוד לא זמינה. רעננו את הדף ונסו שוב.",
  "import_undo:status": "הייבוא עדיין רץ או שכבר בוטל. אם הוא רץ, חכו שיסתיים ונסו שוב.",
  "import_undo:type": "את הייבוא הזה אי אפשר לבטל כאן. בקשו מבעלי העסק או ממנהל מערכת לבטל אותו.",
  "import_undo:expired": "אפשר לבטל ייבוא רק בשבעת הימים הראשונים. אפשר להעביר את הרשומות לסל המחזור ידנית.",
  // FXD-07 (public.undo_import): nothing is undone while a record of the import is no longer the user's to change
  "import_undo:subtasks": "יש משימות מיובאות שנוספו להן תתי-משימות, ולכן אי אפשר לבטל את הייבוא. נתקו או מחקו קודם את תתי-המשימות, ונסו שוב.",
  "import_undo:left": "חלק מהרשומות שנוצרו בייבוא כבר אינן שלכם לשנות, ולכן הייבוא לא בוטל ושום רשומה לא הועברה לסל המחזור. בקשו מבעלי העסק או ממנהל מערכת לבטל אותו.",
  // FLD-08 (migration card_layouts)
  "card_layout:invalid": "התצוגה אינה תקינה, או שאחד השדות הוסר בינתיים. רעננו את הדף ונסו שוב.",
  // AUT-05: the conditions of an automation have a shape the engine does not know
  "automation:conditions": "התנאים של האוטומציה אינם תקינים. רעננו את הדף ונסו שוב.",
  // RET-01 (64) ג: the opt-in run over customers already dormant is for a dormant-customer rule only
  "dormant_backfill:rule": "אפשר להריץ על לקוחות רדומים קיימים רק אוטומציה של לקוח שהפך לרדום. בחרו אוטומציה כזו.",
  // MSG-05 (135) ב
  "message_cancel:channel": "הערוץ לא מוכר. רעננו את הדף ונסו שוב.",
  // FLD (owner, 9 November 2026): a field in use is hidden, not deleted (the action words the reasons from the detail)
  "custom_field:in_use": "אי אפשר למחוק את השדה כי הוא בשימוש. אפשר להסתיר אותו.",
  "custom_field:invalid": "אחד השדות המותאמים אינו תקין, או שהוסר בינתיים. רעננו את הדף ונסו שוב.",
  // LEAD-03 (migration disqualify_reasons)
  "lead:disqualify_reason": "יש לבחור סיבה מהרשימה. אם הרשימה השתנתה, רעננו את הדף.",
  "reasons:max": "אפשר לשמור עד 50 סיבות. מחקו סיבה שלא בשימוש כדי להוסיף חדשה.",
  // LEAD-05 (migration lead_score)
  "lead_score_rules:max": "אפשר לשמור עד 50 כללי ניקוד. מחקו כלל שלא צריך כדי להוסיף חדש.",
  "lead_score_rule:invalid": "הכלל אינו תקין, או שהשדה או הערך שבחרתם הוסרו בינתיים. רעננו את הדף ונסו שוב.",
  // CAP-09 (migration working_hours_leave)
  "member_hours:other_orgs": "המשתמש שייך גם לעסק אחר, ולכן רק הוא יכול לשנות את שעות העבודה שלו, מהחשבון שלו. בקשו ממנו לעדכן אותן.",
  "member_hours:invalid": "שעות העבודה אינן תקינות. בדקו שכל טווח מתחיל לפני שהוא נגמר ושהטווחים לא חופפים.",
  "member_leaves:max": "אפשר לשמור עד 100 חופשות נוכחיות ועתידיות לכל משתמש (חופשות שעברו לא נספרות). מחקו חופשה עתידית כדי להוסיף חדשה.",
  // LEAD-08: a leads import while the business has the leads module switched off
  "module:leads_off": "מודול הלידים כבוי בעסק, ולכן אי אפשר לייבא לידים. אפשר לייבא אנשי קשר, או להפעיל את המודול ב\"הגדרות > מודולים\".",
  "import:status": "ייבוא שהסתיים, נכשל או בוטל לא ממשיך לרוץ. אפשר לייבא שוב.",
  "lead_routing_rules:max": "אפשר לשמור עד 50 כללי חלוקה. מחקו כלל שלא בשימוש כדי להוסיף חדש.",
  "lead_routing_rules:field": "השדה צריך להיות שדה רשימה פעיל של לידים, והערך אחד מהערכים שלו. בחרו שדה וערך מהרשימה.",
  "lead_routing_rules:user_inactive": "אפשר להפנות רק לעובד פעיל בעסק שאינו צופה. בחרו עובד אחר.",
  // HEB-08: who may stand in during an absence
  "member_leaves:deputy_self": "אי אפשר למלא את המקום של עצמך. בחרו עובד אחר.",
  "member_leaves:deputy_inactive": "ממלא המקום צריך להיות עובד פעיל בעסק שאינו צופה בלבד. בחרו עובד אחר.",
  "member_leaves:deputy_absent": "ממלא המקום נעדר בחלק מהימים האלה. בחרו עובד אחר או שנו את התאריכים.",
  "task:deputy_owner": "ממלא מקום לא מעביר משימה לאחראי אחר. אפשר לסיים, לדחות ולערוך אותה.",
  // TASK-07: a team task, for a team the user may not give tasks to
  "task:team": "אפשר לתת משימה לצוות רק אם אתם חברים בו או מנהלים אותו. בחרו צוות אחר, או השאירו את המשימה עליכם.",
  // TASK-06 part B (migration task_subtasks): sub-tasks, one level, following the parent's record
  "task:subtask_depth": "תת-משימה היא רמה אחת בלבד: אי אפשר להוסיף תת-משימה לתת-משימה. קשרו אותה למשימת האב הראשית.",
  "task:parent": "משימת האב לא נמצאה, או שאין לכם הרשאה לערוך אותה. בחרו משימה אחרת.",
  "task:subtask_recurrence": "תת-משימה לא חוזרת. בחרו \"בלי חזרה\" לפני הקישור למשימת אב, או קבעו חזרה במשימת האב.",
  "task:subtask_callback": "משימת שיחה חוזרת לפנייה מטופס לא יכולה להיות תת-משימה או משימת אב. צרו משימה רגילה במקומה.",
  "task:subtask_links": "תת-משימה שייכת לרשומה של משימת האב. כדי לשנות את הקישור, נתקו אותה ממשימת האב או שנו את משימת האב.",
  // LEAD-06 (migration lead_convert_map)
  "convert_map:invalid": "אפשר לבחור רק שדה מאותו סוג. רעננו את הדף ונסו שוב.",
  // DEAL-03 (migration deal_loss_reasons)
  "deal:lost_reason": "הסיבה שנבחרה כבר לא ברשימה. רעננו את הדף ובחרו שוב.",
  // DEAL-04 (migration deal_close_window)
  "deal:closed_at": "תאריך הסגירה לא יכול להיות בעתיד. בחרו את היום או תאריך שעבר.",
  // stuck by time in stage (migration deal_stage_entered)
  "deal:snoozed_until": "תאריך הדחייה לא תקין. בחרו יום שאחרי היום, עד שנה קדימה.",
  // DEAL-11: the deal a follow-up continues is set once, to a live deal the user reads
  "deal:previous_deal": "העסקה הקודמת כבר לא זמינה. רעננו את הדף ונסו שוב.",
  // DQL-04: the first source of a lead (source, campaign, a UTM value) once set
  "lead:first_source_locked": "המקור הראשון של הליד נעול. רק בעלים או מנהל מערכת יכולים לשנות אותו: בקשו מאחד מהם.",
  "contact:first_source_locked": "המקור הראשון של איש הקשר נעול. רק בעלים או מנהל מערכת יכולים לשנות אותו: בקשו מאחד מהם.",
  // DEAL-07: the first-year value would pass the largest amount the system keeps
  "deal:amount_too_big": "שווי השנה הראשונה גדול מדי. הזינו את השווי בעצמכם.",
  // LEAD-04: a person picks only an offerable product (active, not archived)
  "lead:requested_product": "המוצר שנבחר כבר לא זמין. בחרו מוצר פעיל מהקטלוג.",
  // LEAD-04 / CAP-08: the products a form offers are this business's own
  "form:product_ids": "אחד המוצרים שנבחרו כבר לא נמצא בקטלוג. רעננו את הדף ובחרו שוב.",
  "form:product_categories": "אחת הקטגוריות שנבחרו כבר לא קיימת. רעננו את הדף ובחרו שוב.",
  // owner, 25 October 2026: over 100 active products the form must pick what it shows
  "form:products_over": "בטופס אפשר להציג עד 100 מוצרים פעילים. בחרו אילו מוצרים או קטגוריות יוצגו בטופס.",
  // TAX-02 follow-up (trigger org_bank_details_check): no value in the error, so the account never leaks
  "bank:invalid": "פרטי הבנק אינם תקינים. סניף: עד 4 ספרות. חשבון: 2 עד 20 ספרות, ויחד איתו שם הבנק והסניף. תקנו ושמרו שוב.",
  // TAX-03 (migration vat_rates, app.document_vat_rate): a document dated before the first VAT rate
  "vat:before_table": VAT_BEFORE_TABLE,
  // ADM-01 (migration platform_vat_rates, vat_rates_guard): a rate whose day has begun is locked
  "vat:rate_in_force": VAT_RATE_FUTURE_ONLY,
  "vat:date_taken": 'כבר יש שיעור מע"מ שמתחיל בתאריך הזה. ערכו אותו או בחרו תאריך אחר.',
  // ADM-01 (migration platform_subprocessors, subprocessors_guard): an entry in force is locked; it ends from a future day
  "subprocessor:in_force": SUBPROCESSOR_IN_FORCE,
  // ADM-01: the DPA promises 14 days of notice before a new subprocessor
  "subprocessor:notice": SUBPROCESSOR_NOTICE,
  // ADM-01: an end day on or before the start day (guard, ahead of the table's check)
  "subprocessor:end_before_start": "תאריך הסיום צריך להיות אחרי תאריך התחילה. בחרו תאריך סיום מאוחר יותר.",
  // ADM-04 (migration system_banners): a warning the platform marked as staying on screen
  "banner:not_dismissable": "את ההודעה הזו אי אפשר לסגור. היא תיעלם לבד בסוף התקופה שלה.",
  // TRU-01 (migration roadmap): the business's one vote is cast by an owner or admin of an open business, on an item not done
  "roadmap:vote_admin": "רק בעלים ומנהלי מערכת מצביעים בשם העסק. בקשו מאחד מהם להצביע.",
  "roadmap:closed": "העסק סגור כרגע, ולכן אי אפשר להצביע. בעלי העסק רואים את הפרטים ב\"הגדרות > חבילה ושימוש\".",
  "roadmap:done": "הפריט הזה כבר נבנה, וההצבעה עליו הסתיימה.",
  // USR-11 (migration notification_quiet_hours): quiet hours need a start and an end that differ
  "notification_settings:quiet": "שעות השקט צריכות שעת התחלה ושעת סיום שונות. בחרו את שתיהן ונסו שוב.",
  // USR-12 (migration support_requests): 5 requests per person per hour
  "support:rate": `שלחתם כבר 5 פניות בשעה האחרונה. נסו שוב מאוחר יותר, או פנו אלינו ישירות: ${SUPPORT_LINE}.`,
  // IMP-04 (migration background_jobs): three open background jobs per person; mirrors src/features/background/rules.ts
  "background:busy": "יש לכם כבר שלוש עבודות ברקע שעוד לא הסתיימו. אפשר להזמין עוד אחת כשאחת מהן תסתיים.",
  "background:no_file": "הקובץ לא הגיע לשרת. נסו שוב.",
  "background:state": "העבודה הזו כבר לא ממתינה לקובץ. רעננו את הדף כדי לראות את המצב שלה.",
  // TAX-05 (migration tax_calc, app.document_totals); the app checks first with documentTotals() and its own texts
  "totals:invalid": "אי אפשר לחשב את הסכומים. בדקו את הכמויות, המחירים וההנחות.",
  // PRD-04 (migration product_lists)
  "product_categories:max": "אפשר לשמור עד 200 קטגוריות. מחקו קטגוריה שלא בשימוש כדי להוסיף חדשה.",
  "product_categories:depth": "אפשר לשים קטגוריה רק בתוך קטגוריה ראשית, ורק אם אין בתוכה קטגוריות אחרות (עד שתי רמות). בחרו קטגוריה ראשית אחרת.",
  "product_units:max": "אפשר לשמור עד 50 יחידות מידה. מחקו יחידה שלא בשימוש כדי להוסיף חדשה.",
  // PL-02
  // PL-01 follow-up (migration price_list_vat): the VAT setting of a list that has prices
  "price_lists:vat_locked": "אי אפשר לשנות את הגדרת המע\"מ של מחירון שיש בו מחירים. כדי לעבוד אחרת, צרו מחירון חדש.",
  "price_list_lines:tiers": "אפשר לשמור עד 20 מדרגות כמות למוצר אחד במחירון. מחקו מדרגה כדי להוסיף חדשה.",
  // PRD-09 (migration product_bundles)
  "product_bundle:max": "חבילה מחזיקה עד 50 רכיבים. הסירו רכיב כדי להוסיף אחר.",
  "product_bundle:nested": "חבילה לא יכולה להיות רכיב בחבילה אחרת, ומוצר שהוא רכיב בחבילה לא יכול להפוך לחבילה. בחרו מוצר אחר.",
  "product_bundle:not_bundle": "אפשר להוסיף רכיבים רק למוצר מסוג חבילה. שנו קודם את סוג המוצר לחבילה.",
  "product_bundle:has_items": "יש בחבילה רכיבים, ולכן אי אפשר לשנות את הסוג שלה. הסירו קודם את הרכיבים.",
  "product_bundle:component": "המוצר הזה לא פעיל או בארכיון, ולכן אי אפשר להוסיף אותו לחבילה. בחרו מוצר פעיל.",
  // SEG-01 (migration segments)
  "segment_member:invalid": "אפשר להוסיף רשומות רק לסגמנט ידני, ורק מהסוג שלו (לידים או אנשי קשר). בחרו סגמנט ידני מהסוג הנכון.",
  "segment_members:max": "סגמנט ידני מחזיק עד 10,000 רשומות. הסירו רשומות או צרו סגמנט נוסף.",
  // SEG-03
  "campaign_cost:key": "בחרו מקור או כתבו שם קמפיין, כדי שנדע לאן לשייך את העלות.",
  "campaign_cost:vat": "רק עסק שגובה מע\"מ מסמן עלות כ\"כולל מע\"מ\". הורידו את הסימון ושמרו שוב.",
  // SMS-01b (owner (211) א): a sender number is only the business's own phone
  "sms_sender:not_own_phone": "מספר שולח יכול להיות רק מספר הטלפון של העסק, כפי שהוא רשום בפרטי העסק. בחרו את המספר הזה, או שם באותיות באנגלית.",
  // LNK-05, owner (416) א: a payment link reminder is a service message
  "automation:payment_link_service": "תזכורת על קישור תשלום נשלחת רק מתבנית שירות (מסמך מבוקש או גבייה), לא מתבנית שיווקית. בחרו תבנית אחרת.",
  // SMS-02 review (2): a send_sms step of a collection template is saved only by a payment recorder
  "automation:sms_collection": "שלב SMS עם תבנית גבייה יכול לשמור רק מי שרושם תשלומים בעסק. בחרו תבנית אחרת או בקשו מבעלי העסק לשמור את הכלל.",
  // AUT-08: a send_email step of a collection template is saved only by a payment recorder
  "automation:email_collection": "שלב אימייל עם תבנית גבייה יכול לשמור רק מי שרושם תשלומים בעסק. בחרו תבנית אחרת או בקשו מבעלי העסק לשמור את הכלל.",
  // SMS (owner (210) ב): not in the personal plan
  "feature:sms": "שליחת SMS אינה כלולה בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  // RET-02 (owner (273): basic and up)
  "feature:review_requests": "בקשת ביקורת מלקוחות אינה כלולה בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "review_request:url": "הקישור אינו תקין. העתיקו קישור לדף הביקורות של העסק שמתחיל ב-https://, למשל מ-Google, מפייסבוק, מ-easy או מזאפ.",
  "review_request:url_long": "הקישור לביקורת ארוך מדי (עד 300 תווים). העתיקו קישור קצר יותר לדף הביקורות של העסק.",
  "review_request:external_off": `צוות המערכת כיבה את הקישורים החיצוניים של העסק, ולכן אי אפשר להפעיל בקשת ביקורת או לשנות את הקישור. לבירור פנו לתמיכה: ${SUPPORT_LINE}.`,
  "review_request:incomplete": "כדי להפעיל בקשת ביקורת צריך קישור לביקורת ולפחות אפשרות אחת של מתי לשלוח. מלאו את הקישור וסמנו מתי לשלוח.",
  "feature:campaign_costs": "עלויות קמפיינים ודוח ההחזר על ההשקעה אינם כלולים בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  // PKG-01, PKG-02 (migrations punch_cards, punch_card_uses)
  "feature:signatures": "תבניות מסמך אינן כלולות בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "feature:recurring_billing": "חיובים חוזרים אינם כלולים בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "recurring_billing:fixed": "הלקוח, המחזור ותאריך ההתחלה של חיוב חוזר לא משתנים. אפשר לבטל אותו וליצור חיוב חדש.",
  "recurring_billing:cancelled": "החיוב החוזר בוטל, ולכן אי אפשר לשנות אותו. אפשר ליצור חיוב חדש ללקוח.",
  "recurring_billing:status": "אי אפשר לעבור למצב הזה. אפשר להשהות חיוב פעיל, לחדש חיוב מושהה או שנכשל, ולבטל חיוב עם סיבה.",
  "recurring_billing:cancel_reason": "כדי לבטל חיוב חוזר יש לכתוב סיבה, עד 500 תווים.",
  "recurring_billing:end_date": "תאריך הסיום צריך להיות אחרי תאריך ההתחלה. בחרו תאריך אחר או השאירו ריק.",
  "recurring_billing:deal": "העסקה לא נמצאה או שייכת ללקוח אחר. בחרו עסקה של הלקוח הזה.",
  "recurring_billing:make_up_pending": "המחזורים שעברו עדיין לא נוצרו. אפשר לשנות את יום החיוב או את תאריך הסיום אחרי שייווצרו, או להשהות את החיוב ולחדש אותו בלי השלמה.",
  "recurring_billing:deal_exists": "לעסקה הזו כבר יש חיוב חוזר פעיל. פתחו אותו מכרטיס הלקוח.",
  "recurring_billing:deal_not_won": "אפשר ליצור חיוב חוזר רק מעסקה שנסגרה בהצלחה. סגרו את העסקה ונסו שוב.",
  "recurring_billing:deal_customer": "לעסקה אין איש קשר או חברה. הוסיפו לקוח לעסקה ונסו שוב.",
  "recurring_billing:deal_no_lines": "בעסקה אין שורות חוזרות (חודשיות, רבעוניות או שנתיות) שאפשר להעתיק. הוסיפו שורה חוזרת ונסו שוב.",
  "recurring_billing_lines:max": "אפשר עד 200 שורות בחיוב חוזר אחד. מחקו שורה כדי להוסיף חדשה.",
  "recurring_billing_lines:product": "המוצר שנבחר לא פעיל או בארכיון. בחרו מוצר פעיל מהקטלוג.",
  "recurring_billing_lines:price_list": "מחיר ממחירון צריך לציין את המחירון. בחרו את המוצר שוב כדי שהמחיר יחושב מחדש.",
  "recurring_cycle:fixed": "התאריך והסכומים של מחזור לא משתנים. אפשר לשייך מסמך או לסמן שהמחזור דולג.",
  "recurring_cycle:document": "אפשר לשייך רק חשבונית מס, חשבונית מס קבלה, קבלה או חשבון עסקה פעילים של אותו לקוח. בדקו את המסמך ונסו שוב.",
  "recurring_cycle:document_used": "המסמך הזה כבר משויך למחזור אחר. בחרו מסמך אחר.",
  "recurring_cycle:status": "כדי לסמן שהמחזור תועד יש לשייך אליו מסמך. מחזור שיש לו מסמך לא מסומן כדולג.",
  "recurring_cycle:due_document": "מחזור שיש לו מסמך חוזר להמתנה רק כשמסירים ממנו את המסמך.",
  "feature:punch_cards": "כרטיסיות אינן כלולות בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.",
  "punch_card:meeting_types": "אחד מסוגי הפגישה שנבחרו כבר לא קיים. רעננו את הדף ובחרו שוב.",
  "punch_card:kind_in_use": "לכרטיסייה הזו יש לקוחות עם כרטיסיות פעילות, ולכן אי אפשר לשנות את הסוג שלה. אפשר להעביר אותה לארכיון.",
  "punch_card:contact": "אי אפשר לפתוח או להעביר כרטיסייה לאיש הקשר הזה. ייתכן שהוא נמחק או שאין לכם גישה אליו. בחרו איש קשר אחר.",
  "punch_card:product": "בחרו כרטיסייה פעילה מהקטלוג, שמוגדר בה מספר כניסות.",
  "punch_card:payment": "התשלום שנבחר לא שייך לאיש הקשר הזה, או שהוא בוטל. בחרו תשלום שנרשם לו.",
  "activity:punch_card_entry": "רישום של כרטיסייה שנפתחה אוטומטית הוא חלק מההיסטוריה, ואי אפשר לערוך או למחוק אותו.",
  "punch_card:not_quick_sale": "אפשר לפתוח כרטיסיות כך רק מיד אחרי מכירה מהירה. פתחו את הכרטיסייה מהכרטיסיות של הלקוח.",
  "punch_card:payment_used": "התשלום הזה כבר מכסה את הכרטיסיות שנפתחו ממנו. בחרו תשלום אחר, או רשמו תשלום חדש.",
  "punch_card:activate_admin": "הפעלה ידנית בלי תשלום מותרת לבעלים ולמנהלי מערכת בלבד. בקשו מאחד מהם, או רשמו תשלום.",
  "punch_card:not_pending": "הכרטיסייה כבר פעילה או מבוטלת. רעננו את הדף.",
  "punch_card:cancelled": "הכרטיסייה מבוטלת. אפשר לפתוח כרטיסייה חדשה.",
  "punch_card:reason": "כתבו נימוק (עד 500 תווים).",
  "punch_card_use:returned": "הכניסה הזו כבר הוחזרה. רעננו את הדף.",
  // PKG-06 (migration punch_card_recipients)
  "punch_recipient:line": "מקבל שירות נבחר רק בשורה של כרטיסייה. בשורות אחרות השאירו את השדה ריק.",
  "punch_recipient:contact": "אי אפשר לבחור את איש הקשר הזה כמקבל השירות. ייתכן שהוא בסל המחזור או שאין לכם גישה אליו. בחרו איש קשר אחר.",
  "punch_recipient:not_linked": "מקבל השירות צריך להיות קשור למשלם (קשר בין אנשי קשר) או עובד של החברה המשלמת. הוסיפו את הקשר ונסו שוב.",
  // DLI-01, DLI-02, PL-03 (migration deal_lines)
  "deal_lines:max": "אפשר עד 200 שורות מוצר בעסקה אחת. מחקו שורה כדי להוסיף חדשה.",
  "deal_lines:vat_mode": "הגדרת המע\"מ של השורות השתנתה בזמן שמילאתם. רעננו את הדף ונסו שוב.",
  "deal_lines:product": "המוצר שנבחר לא פעיל או בארכיון. בחרו מוצר פעיל מהקטלוג.",
  "deal_lines:price_list": "חסר המחירון שממנו נלקח המחיר. רעננו את הדף ונסו שוב.",
  // QUO-01, QUO-02 (migration quotes)
  "quote:contact": "אי אפשר לקשר את איש הקשר הזה להצעה. ייתכן שהוא בסל המחזור או שאין לכם גישה אליו. בחרו איש קשר אחר.",
  "quote:company": "אי אפשר לקשר את החברה הזו להצעה. ייתכן שהיא בסל המחזור או שאין לכם גישה אליה. בחרו חברה אחרת.",
  // QUO-07
  "quote:not_sent": "קישור ללקוח נוצר רק להצעה שנשלחה. סמנו קודם את ההצעה כנשלחה.",
  "quote:closed": "ההצעה בוטלה או שתוקפה עבר, ולכן אין לה קישור ללקוח. אם תוקפה עבר, אפשר ליצור לה גרסה חדשה ולשלוח אותה.",
  "quote:empty": "אי אפשר לשלוח הצעה בלי שורות. הוסיפו לפחות שורה אחת.",
  "quote:vat_unknown": 'עוד לא נקבע המעמד של העסק במע"מ, ולכן אי אפשר לשלוח את ההצעה. בעלי העסק קובעים אותו ב"הגדרות > מע"מ ופרטים למסמכים".',
  "quote_pdf:draft": "לטיוטה אין קובץ PDF. שלחו את ההצעה, והקובץ יישמר.",
  "quote_pdf:closed": "קובץ PDF נשמר רק להצעה שנשלחה ועדיין פתוחה (נשלחה או נצפתה). להצעה שנדחתה או שתוקפה עבר אפשר ליצור גרסה חדשה ולשלוח אותה.",
  "quote_pdf:invalid": "קובץ ה-PDF לא נשמר. נסו שוב בעוד רגע.",
  // QUO-09 signed PDF
  "quote_pdf:not_accepted": "PDF חתום נשמר רק להצעה שהלקוח אישר וחתם עליה. PDF חתום נוצר רק אחרי שהלקוח מאשר את ההצעה.",
  "quote_pdf:version": "קובץ ה-PDF של ההצעה לא נשמר. נסו שוב בעוד רגע.",
  // ORD-05 PDF (migration order_pdfs)
  "order_pdf:draft": "לטיוטה אין קובץ PDF. אשרו את ההזמנה, והקובץ יישמר כשהיא מקבלת מספר.",
  "order_pdf:closed": "קובץ PDF חדש לא נשמר להזמנה שבוטלה או שהלקוח שלה נמחק. קבצים שנשמרו קודם נשארים בהזמנה, ואם צריך אפשר ליצור הזמנה חדשה.",
  "order_pdf:invalid": "קובץ ה-PDF לא נשמר. נסו שוב בעוד רגע.",
  "order_pdf:version": "קובץ ה-PDF של ההזמנה עודכן בינתיים. נסו שוב בעוד רגע.",
  "quote:frozen": "אי אפשר לשנות מחירים, הנחה או מע\"מ בהצעה שכבר אינה טיוטה. כדי לשנות, צרו גרסה חדשה של ההצעה.",
  // QUO-16: the timeline entries of a sent, accepted or declined quote are history
  "activity:quote_entry": "רישום של הצעת מחיר בציר הזמן נכתב על ידי המערכת, ואי אפשר ליצור, לשנות או למחוק אותו.",
  // ORD-05b
  "activity:order_entry": "תשובת הלקוח להזמנה בציר הזמן נכתבת על ידי המערכת, ואי אפשר ליצור, לשנות או למחוק אותה.",
  "activity:money_entry": "רישום של מסמך או תשלום בציר הזמן נכתב על ידי המערכת, ואי אפשר ליצור, לשנות או למחוק אותו.",
  // LNK-05: a failed, expired or abandoned payment link on the timeline
  "activity:payment_link_entry": "רישום של קישור תשלום בציר הזמן נכתב על ידי המערכת, ואי אפשר ליצור, לשנות או למחוק אותו.",
  "activity:record_link_entry": "רישום על קישור שהוסר בציר הזמן נכתב על ידי המערכת, ואי אפשר ליצור, לשנות או למחוק אותו.",
  // LIB-02 (293)-(296): the customer opened a link from the library
  "activity:library_entry": "רישום על פתיחת קישור מהספרייה בציר הזמן נכתב על ידי המערכת, ואי אפשר ליצור, לשנות או למחוק אותו.",
  // QUO-12: versions of a sent quote
  "quote:no_redraft": "הצעה שנשלחה לא חוזרת לטיוטה. כדי לשנות אותה, צרו גרסה חדשה.",
  "quote_version:draft": "זו טיוטה: אפשר לערוך אותה ישירות.",
  "quote_version:closed": "ההצעה כבר אושרה או בוטלה, ולכן אי אפשר ליצור לה גרסה חדשה. להצעה שאושרה אפשר ליצור תוספת בכפתור \"תוספת להצעה\".",
  // QUO-11: cancelling a sent quote (public.quote_cancel)
  "quote_cancel:draft": "טיוטה לא מבטלים. אפשר למחוק אותה.",
  "quote_cancel:accepted": "אי אפשר לבטל כאן הצעה שהלקוח כבר אישר. בקשו מבעלים או ממנהל מערכת לבטל אותה עם סיבה.",
  "quote_cancel:closed": "ההצעה כבר נדחתה או בוטלה. רעננו את הדף כדי לראות את המצב שלה.",
  // QUO-11: cancelling an accepted quote (public.quote_cancel_accepted, owners and admins)
  "quote_cancel:not_accepted": "רק הצעה שהלקוח אישר מבטלים כאן. כדי לבטל הצעה שעוד לא אושרה, לחצו על \"ביטול ההצעה\".",
  "quote_cancel:reason": "יש לכתוב סיבה לביטול (עד 500 תווים).",
  "quote_version:exists": "להצעה הזאת כבר יש גרסה חדשה. המשיכו לעבוד על הגרסה החדשה.",
  "quote_version:not_sent": "גרסה חדשה נוצרת רק מהצעה שנשלחה. אפשר לערוך את הטיוטה ישירות.",
  "quote_version:parent": "גרסה חדשה שייכת לאותה עסקה ולאותו איש קשר. צרו אותה בכפתור \"עריכה בגרסה חדשה\" בהצעה עצמה.",
  "quote_version:fixed": "אי אפשר לשנות לאיזו הצעה הגרסה שייכת. כדי להתחיל הצעה נפרדת, שכפלו את ההצעה בכפתור \"שכפול\".",
  // GAP-10: addenda to an accepted quote
  "quote_addendum:not_accepted": "תוספת נוצרת רק להצעה שהלקוח אישר. לפני האישור אפשר לשנות את ההצעה בכפתור \"עריכה בגרסה חדשה\".",
  "quote_addendum:of_addendum": "אי אפשר ליצור תוספת לתוספת. צרו תוספת נוספת להצעה המקורית.",
  "quote_addendum:parent": "תוספת שייכת לאותה עסקה ולאותו איש קשר של ההצעה המקורית. צרו אותה בכפתור \"תוספת להצעה\" בהצעה המקורית.",
  "quote_addendum:version": "גרסה חדשה של תוספת נשארת תוספת לאותה הצעה. לתוספת להצעה אחרת, צרו תוספת חדשה מההצעה ההיא.",
  "quote_addendum:fixed": "אי אפשר להעביר תוספת להצעה אחרת. צרו תוספת חדשה מההצעה הנכונה.",
  // ORD-01 / ORD-02 / ORD-03
  "order:confirm": "טיוטה מקבלת מספר רק בכפתור \"אישור ההזמנה\". לחצו עליו כשההזמנה מוכנה.",
  "order:no_redraft": "הזמנה שאושרה לא חוזרת לטיוטה. אפשר לבטל אותה וליצור הזמנה חדשה.",
  "order:cancelled": "הזמנה שבוטלה נשארת כפי שהיא: אי אפשר להחזיר אותה או לשנות בה דבר. אם צריך, צרו הזמנה חדשה.",
  "order:frozen": "בהזמנה שאושרה אי אפשר לשנות שורות, מחירים או לקוח. כדי לשנות מחיר, צרו תוספת להצעה.",
  "order:vat_locked": "אי אפשר לשנות את הגדרת המע\"מ של הזמנה שיש בה שורות. מחקו את השורות או צרו הזמנה חדשה.",
  "order:customer": "להזמנה צריך איש קשר או חברה. בחרו אחד מהם.",
  "order:contact": "אי אפשר לקשר את איש הקשר הזה להזמנה. ייתכן שהוא בסל המחזור או שאין לכם גישה אליו. בחרו איש קשר אחר.",
  "order:company": "אי אפשר לקשר את החברה הזו להזמנה. ייתכן שהיא בסל המחזור או שאין לכם גישה אליה. בחרו חברה אחרת.",
  "order:numbered": "הזמנה שאושרה לא נמחקת. אפשר לבטל אותה.",
  "order:empty": "אי אפשר לאשר הזמנה בלי שורות. הוסיפו לפחות שורה אחת.",
  "order:vat_unknown": 'עוד לא נקבע המעמד של העסק במע"מ, ולכן אי אפשר לאשר את ההזמנה. בעלי העסק קובעים אותו ב"הגדרות > מע"מ ופרטים למסמכים".',
  "order:quote_not_accepted": "הזמנה נוצרת מהצעה שהלקוח אישר. חכו לאישור הלקוח, או צרו הזמנה בכפתור \"הזמנה חדשה\" בכרטיס הרשומה.",
  "order:exists": "כבר נוצרה הזמנה מזה. פתחו אותה מכרטיס ההזמנות.",
  "order:deal_not_won": "הזמנה מעסקה נוצרת רק מעסקה שנסגרה בהצלחה. סגרו קודם את העסקה בהצלחה.",
  "order:use_quote": "לעסקה יש הצעת מחיר שאושרה. צרו את ההזמנה מההצעה, כדי שהשורות והמחירים יהיו כפי שהלקוח אישר.",
  "order_lines:max": "אפשר עד 200 שורות בהזמנה אחת. מחקו שורה כדי להוסיף חדשה.",
  "order_lines:product": "המוצר שנבחר לא פעיל או בארכיון. בחרו מוצר פעיל מהקטלוג.",
  "quote_version:previous_decided": "הלקוח כבר אישר או דחה את ההצעה הקודמת, ולכן אי אפשר לשלוח את הגרסה הזאת. אפשר למחוק את הטיוטה.",
  "quote:superseded": "נשלחה כבר גרסה חדשה של ההצעה, ולכן אי אפשר לאשר או לדחות את הקודמת. עבדו על הגרסה החדשה.",
  // QUO-18: sending a quote to its customer
  "quote_message:channel": "אפשר לשלוח הצעת מחיר באימייל או ב-SMS, מתבנית של הערוץ שנבחר.",
  "quote_message:not_permitted": "אין לכם הרשאה לשלוח את ההצעה הזאת ללקוח. בקשו ממי שאחראי על העסקה לשלוח אותה.",
  "quote_message:not_found": "ההצעה לא נמצאה. אולי היא נמחקה. רעננו את הדף ונסו שוב.",
  "quote_message:link_closed": "הדפים ללקוחות של העסק סגורים כרגע, ולכן הלקוח לא יוכל לפתוח את הקישור. ההצעה לא נשלחה. פנו לבעלי העסק.",
  "quote_message:no_contact": "להצעה אין איש קשר שאפשר לשלוח אליו. קשרו איש קשר לעסקה ונסו שוב.",
  "quote_message:template": "התבנית לא נמצאה. אולי היא נמחקה. בחרו תבנית אחרת.",
  "quote_message:type": "הצעת מחיר נשלחת מתבנית מסוג \"מסמך שהלקוח ביקש\". בחרו תבנית כזאת.",
  "quote_message:no_validity": "בתבנית יש {תוקף}, אבל להצעה אין תאריך תוקף. בחרו תבנית אחרת.",
  // GAP-09
  "quote:schedule_total": "לוח התשלומים צריך להגיע בדיוק ל-100% לפני שליחה. תקנו את האחוזים, או מחקו את הלוח.",
  "quote_schedule:over": "סך האחוזים בלוח התשלומים עובר 100%. הקטינו אחוז באחד התשלומים.",
  "quote_schedule:max": "אפשר עד 20 תשלומים בלוח אחד. מחקו או אחדו תשלומים כדי להוסיף חדש.",
  // ORD-05: the customer's link to an order
  "order_link:draft": "קישור ללקוח נוצר רק להזמנה שאושרה וקיבלה מספר. אשרו קודם את ההזמנה.",
  // ORD-06 part two: documents and payments of an order
  "order_money:draft": "מסמכים ותשלומים רושמים רק בהזמנה שאושרה וקיבלה מספר. אשרו קודם את ההזמנה.",
  "order_money:parent": "מסמך או תשלום של הזמנה נרשם על העסקה או איש הקשר של ההזמנה עצמה. בחרו אחד מהם.",
  "order_link:cancelled": "להזמנה שבוטלה לא יוצרים קישור חדש. אם צריך, צרו הזמנה חדשה ושלחו לה קישור.",
  "order_link:customer_deleted": "הלקוח של ההזמנה נמחק, ולכן אין לה קישור. אם צריך, צרו הזמנה חדשה ללקוח קיים.",
  // BAL-04: the customer's statement link
  "consent_link:no_address": "לרשומה אין כתובת לערוץ הזה. הוסיפו אימייל או טלפון, ואז צרו את הקישור.",
  "consent_link:no_key": "אי אפשר ליצור קישור להעדפות כרגע: מפתח ההגנה של ההסכמות עוד לא הוגדר. פנו לתמיכה.",
  "consent_link:deleted": "הרשומה בסל המחזור, ולכן לא יוצרים לה קישור להעדפות. שחזרו אותה מסל המחזור כדי ליצור קישור.",
  "document_link:type": "למסמך מהסוג הזה אין קישור ללקוח. אפשר לשלוח ללקוח את דף החשבון שלו מכרטיס הלקוח.",
  "document_link:cancelled": "המסמך בוטל, ולכן לא יוצרים לו קישור ללקוח. שלחו ללקוח את המסמך שהחליף אותו.",
  "document_link:deleted": "הרשומה של המסמך בסל המחזור, ולכן לא יוצרים לו קישור ללקוח. שחזרו אותה מסל המחזור כדי ליצור קישור.",
  "document_link:too_many": "יותר מדי מסמכים בבקשה אחת. רעננו את הדף ונסו שוב.",
  // DOC-15 part 3: the document's link by our email
  "document_message:not_permitted": "אין לכם הרשאה לשלוח את המסמך הזה ללקוח. בקשו ממי שרושם מסמכים בעסק לשלוח אותו.",
  "document_message:link_closed": "הדפים ללקוחות של העסק סגורים כרגע, ולכן הלקוח לא יוכל לפתוח את הקישור. המסמך לא נשלח. פנו לבעלי העסק.",
  "document_message:no_contact": "למסמך אין איש קשר שאפשר לשלוח אליו. קשרו איש קשר למסמך או לעסקה ונסו שוב.",
  "document_message:no_template": "אין תבנית אימייל פעילה למסמכים. בהגדרות, בתבניות ההודעות, הפעילו את התבנית \"מסמך ללקוח (אימייל)\", או פנו לתמיכה.",
  "document_message:templates_full": "רשימת התבניות מלאה (50), ולכן אין תבנית לשליחת מסמכים. מחקו תבנית שלא בשימוש ונסו שוב.",
  "document_message:provider_delivery": "העסק בחר שספק החשבוניות ישלח את המסמכים ללקוחות, ולכן המערכת לא שולחת אימייל משלה. אפשר לשלוח את הקישור בוואטסאפ או מתוכנת הדואר שלכם.",
  "statement_link:company": "לאיש קשר שמשויך לחברה, דף החשבון הוא של החברה. צרו את הקישור בכרטיס החברה.",
  "statement_link:deleted": "הלקוח בסל המחזור, ולכן לא יוצרים לו קישור לדף חשבון. שחזרו אותו מסל המחזור כדי ליצור קישור.",
  "statement_link:partial": "חלק מהמסמכים או התשלומים של הלקוח מוסתרים מכם, ולכן אי אפשר ליצור קישור לדף החשבון. בקשו מבעלים או ממנהל מערכת ליצור אותו.",
  // LIB-02: a library item sent by a tracked link
  // BIZ-05
  "prefill_form:field": "אחד השדות שנבחרו אינו זמין בטופס כזה, או שנבחר פעמיים. בחרו שדות פעילים של סוג הרשומה, כל שדה פעם אחת.",
  "prefill_form:sensitive": "שדה שסומן כמידע רגיש לא נכנס לטופס השלמת פרטים. הסירו אותו מהטופס, או בטלו את הסימון שלו בהגדרות השדות.",
  // USR-09: a staff invitation by email
  "invitation_email:not_pending": "ההזמנה כבר לא ממתינה (התקבלה, בוטלה או פג תוקפה). צרו הזמנה חדשה.",
  // RPT-03: a report sent by email on a schedule
  "report_schedule:report": "אי אפשר לתזמן את הדוח הזה. בחרו דוח מהרשימה.",
  "report_schedule:period": "בחרו תקופה לדוח.",
  "report_schedule:unavailable": "הדוח הזה לא זמין בעסק כרגע: הוא לא כלול בחבילה, או שהמודול שלו כבוי. בחרו דוח אחר.",
  "report_schedule:recipients": "בחרו לפחות נמען אחד.",
  "report_schedule:recipients_max": "אפשר לשלוח דוח מתוזמן לעד 20 נמענים.",
  "report_schedule:recipient": "נמען של דוח מתוזמן הוא משתמש פעיל בעסק. בחרו נמען מרשימת המשתמשים.",
  "report_schedule:recipient_role": "את הדוח הזה מקבלים רק בעלים, מנהלי מערכת ומנהלים. בחרו נמענים בתפקידים האלה.",
  "report_schedules:max": "אפשר לשמור עד 20 דוחות מתוזמנים. מחקו דוח שאינו בשימוש כדי להוסיף חדש.",
  "prefill_forms:max": "אפשר לשמור עד 50 טפסים להשלמת פרטים. מחקו טופס שאינו בשימוש כדי להוסיף חדש.",
  "prefill_link:form": "אי אפשר לשלוח את הטופס הזה לרשומה הזאת: הוא כבוי או שהוא לסוג רשומה אחר.",
  "prefill_link:record": "הרשומה בסל המחזור או שהליד כבר הומר, ולכן לא שולחים לה טופס. שחזרו אותה מסל המחזור, או שלחו את הטופס לאיש הקשר שנוצר מהליד.",
  "prefill_link:rate": "נוצרו יותר מדי קישורים בשעה האחרונה. נסו שוב מאוחר יותר.",
  "activity:prefill_entry": "את הרישום של טופס שהלקוח מילא כותבת המערכת בלבד, ואי אפשר לשנות או למחוק אותו.",
  "library_link:item": "אי אפשר לשלוח את הפריט הזה עכשיו: הוא כבוי, לא בתוקף היום, או שעדיין אין לו קובץ.",
  "library_link:record": "הרשומה בסל המחזור, ולכן לא שולחים לה קישורים. שחזרו אותה מסל המחזור כדי לשלוח.",
  "library_link:rate": "נוצרו יותר מדי קישורים בשעה האחרונה. נסו שוב מאוחר יותר.",
  // ORD-04: an order's payment schedule
  "order:schedule_total": "לוח התשלומים צריך להגיע בדיוק ל-100% לפני אישור ההזמנה. תקנו את האחוזים, או מחקו את הלוח.",
  "order_schedule:over": "סך האחוזים בלוח התשלומים עובר 100%. הקטינו אחוז באחד התשלומים.",
  "order_schedule:max": "אפשר עד 20 תשלומים בלוח אחד. מחקו או אחדו תשלומים כדי להוסיף חדש.",
  "quote:vat_locked": "אי אפשר לשנות את הגדרת המע\"מ של הצעה שיש בה שורות. מחקו את השורות או צרו הצעה חדשה.",
  "quote_lines:max": "אפשר עד 200 שורות בהצעה אחת. מחקו שורה כדי להוסיף חדשה.",
  "quote_lines:product": "המוצר שנבחר לא פעיל או בארכיון. בחרו מוצר פעיל מהקטלוג.",
  "quote_lines:price_list": "חסר המחירון שממנו נלקח המחיר. רעננו את הדף ונסו שוב.",
  // RVW-50: an order line's price source and its price list must match (ORD-01, PL-03)
  "order_lines:price_list": "מקור המחיר והמחירון של השורה לא תואמים. רעננו את הדף ונסו שוב.",
  // RVW-50: the won window of an accepted quote (QUO-13, public.quote_win_deal / quote_lines_to_deal)
  "quote_deal:no_deal": "ההצעה לא שייכת לעסקה, ולכן אין עסקה לעדכן לפיה. אפשר ליצור עסקה מכרטיס איש הקשר ולשייך אליה את ההצעה.",
  "quote_deal:not_accepted": "רק הצעה שהלקוח אישר מעדכנת את העסקה. רעננו את הדף ובדקו את מצב ההצעה.",
  // RVW-50 (found by the hint guard): a business in read-only mode, and a closed status picked as the default
  "org:read_only": "העסק במצב קריאה בלבד, ולכן אי אפשר לשמור שינויים. בעלי העסק רואים את הפרטים ב\"הגדרות > חבילה ושימוש\".",
  "lead_status:default_open": "רק סטטוס פתוח יכול להיות סטטוס ברירת המחדל. בחרו סטטוס פתוח.",
  // QUO-04 (migration quote_templates)
  "quote_template_lines:max": "אפשר עד 200 שורות בתבנית אחת. מחקו שורה כדי להוסיף חדשה.",
  "quote_templates:quote": "ההצעה לא נמצאה. רעננו את הדף ונסו שוב.",
  "quote_lines:order": "סדר השורות לא תקין. רעננו את הדף ונסו שוב.",
  // QUO-03 (migration number_sequences)
  "number_sequences:start_locked": "כבר ניתן מספר בסדרה הזו, ולכן אי אפשר לשנות את המספר ההתחלתי. אפשר לשנות את הקידומת.",
  "number_sequences:last_number": "אי אפשר להחזיר את המספור אחורה. אפשר לקבוע רק מספר גבוה יותר למספר הבא.",
  "number_sequences:fixed": "אי אפשר להעביר סדרת מספור לסוג אחר.",
  "number_sequences:not_forward": "המספר הבא החדש צריך להיות גבוה מהמספר הבא הנוכחי. רעננו את הדף ונסו שוב.",
  "number_sequences:not_used": "עדיין לא ניתן מספר בסדרה הזו. אפשר לשנות את המספר ההתחלתי.",
  "number_sequences:range": "המספר הבא צריך להיות עד 999,999,999. בחרו מספר קטן יותר.",
  "number_sequences:exhausted": "הסדרה הגיעה למספר 999,999,999 ואין בה עוד מספרים. אפשר לשנות את הקידומת, אבל לא להתחיל את המספור מחדש. לבירור פנו לתמיכה.",
  "number_sequences:delete": "אי אפשר למחוק סדרת מספור, כדי שמספר לא יחזור.",
  "org:closed": `העסק סגור, ולכן אי אפשר ליצור בו מסמך חדש. לבירור פנו לתמיכה: ${SUPPORT_LINE}.`,
  // WA-01 (migration whatsapp_templates)
  "whatsapp_templates:max": "אפשר לשמור עד 50 תבניות. מחקו תבנית שלא בשימוש כדי להוסיף חדשה.",
  // HEB-01 (migration gender)
  "whatsapp_template:variant": VARIANT_PROBLEM_MESSAGES.variant,
  "whatsapp_template:neutral": VARIANT_PROBLEM_MESSAGES.neutral,
  // MSG-02 (migration message_templates)
  "message_templates:max": "אפשר לשמור עד 50 תבניות הודעה. מחקו תבנית שלא בשימוש כדי להוסיף חדשה.",
  "message_template:field": "בנוסח יש שדה שהמערכת לא מכירה. אפשר להשתמש רק בשדות שברשימה, כתובים בדיוק כך, למשל {שם פרטי}.",
  "message_template:variant": VARIANT_PROBLEM_MESSAGES.variant,
  "message_template:neutral": VARIANT_PROBLEM_MESSAGES.neutral,
  // SPD-04, owner (282) ב: an instant reply holds no offer or external link; the system's templates are not deleted
  "message_template:offer": INSTANT_REPLY_OFFER,
  "message_template:instant_reply_link": INSTANT_REPLY_LINK,
  "message_template:instant_reply_delete": INSTANT_REPLY_DELETE,
  "message_template:instant_reply_kind": INSTANT_REPLY_KIND,
  // DOC-15 part 3: the system's template for the documents email is kept
  "message_template:document_link_delete": "אי אפשר למחוק את תבנית האימייל למסמכים. אפשר לערוך את הנוסח או לכבות אותה.",
  "message_template:document_link_kind": "תבנית האימייל למסמכים נשארת אימייל מסוג מסמך מבוקש. אפשר לערוך את השם, הנושא והנוסח.",
  "message_template:document_link_field": "תבנית האימייל למסמכים חייבת לכלול את הקישור למסמך. הוסיפו לנוסח את השדה {קישור למסמך} ונסו שוב.",
  // EML-02 (migration record_email)
  "record_email:not_found": "הרשומה לא נמצאה, או שאין לכם גישה אליה. רעננו את הדף ונסו שוב.",
  "record_email:kind": "אפשר לשלוח אימייל רק מכרטיס של ליד, איש קשר או עסקה.",
  // raised as 42501: dbErrorMessage answers NO_PERMISSION before this map; kept here so the hint is named
  "record_email:not_permitted": NO_PERMISSION,
  // retired by _record_email_library_service.sql (owner (198) ב); kept because _record_email.sql still names it
  "record_email:library_service": "קבצים מספריית התוכן נשלחים רק עם תבנית שיווקית. הסירו אותם או בחרו תבנית שיווקית.",
  "record_email:library_automation": "קבצים מספריית התוכן נשלחים רק בשליחה ידנית מכרטיס הרשומה, לא מאוטומציה. הסירו אותם מהשלב.",
  "record_email:no_contact": "לעסקה אין איש קשר פעיל שאפשר לשלוח אליו. הוסיפו איש קשר לעסקה ונסו שוב.",
  "record_email:no_address": "לרשומה אין כתובת אימייל. הוסיפו כתובת ונסו שוב.",
  "record_email:template": "התבנית לא נמצאה. רעננו את הדף ובחרו תבנית אחרת.",
  "record_email:channel": "אפשר לשלוח מכאן רק תבנית אימייל. בחרו תבנית אימייל.",
  "record_email:type": "את סוג ההודעה הזה המערכת שולחת לבד בזמן המתאים, ולא מכרטיס הרשומה. בחרו תבנית אחרת.",
  "record_email:not_sendable": "התבנית הזו לא תישלח כרגע. בדקו אותה במסך תבניות ההודעה.",
  "record_email:file": "אחד הקבצים כבר לא שייך לרשומה או שאין לכם גישה אליו. רעננו את הדף ובחרו שוב.",
  "record_email:files_max": "אפשר לצרף עד 5 קבצים לאימייל אחד. הסירו קובץ ונסו שוב.",
  "record_email:files_size": "הקבצים גדולים מדי יחד: אפשר לצרף עד 10MB לאימייל אחד. הסירו קובץ ונסו שוב.",
  "record_email:collection": "תבנית גבייה נשלחת רק על ידי מי שרושם תשלומים בעסק. בחרו תבנית אחרת.",
  "record_email:library": "אחד הקבצים מהספרייה כבר לא זמין לשליחה (כבוי, מחוץ לתוקף או הוחלף). רעננו את הדף ובחרו שוב.",
  "record_email:rate": "שלחתם הרבה אימיילים בשעה האחרונה. אפשר לשלוח עד 30 בשעה. נסו שוב מאוחר יותר.",
  // SGN-01 (migration document_templates)
  "document_templates:max": "אפשר לשמור עד 50 תבניות מסמך. מחקו תבנית שלא בשימוש כדי להוסיף חדשה.",
  // LEGAL-2 (7): the health declaration is not released until PRV-05
  "document_template:health_closed": "אי אפשר עדיין ליצור תבנית של הצהרת בריאות, כי היא כוללת מידע רפואי רגיש. אפשר לבחור סוג מסמך אחר.",
  "document_template:field": "בנוסח יש שדה שהמערכת לא מכירה לסוג הרשומה הזה. אפשר להשתמש רק בשדות שברשימה, כתובים בדיוק כך, למשל {שם מלא}.",
  "document_template:variant": VARIANT_PROBLEM_MESSAGES.variant,
  "document_template:neutral": VARIANT_PROBLEM_MESSAGES.neutral,
  // SMS-02 (migration sms_b_send)
  "record_sms:not_found": "הרשומה לא נמצאה, או שאין לכם גישה אליה. רעננו את הדף ונסו שוב.",
  "record_sms:kind": "אפשר לשלוח SMS רק מכרטיס של ליד, איש קשר או עסקה.",
  // raised as 42501: dbErrorMessage answers NO_PERMISSION before this map; kept here so the hint is named
  "record_sms:not_permitted": NO_PERMISSION,
  "record_sms:no_contact": "לעסקה אין איש קשר פעיל שאפשר לשלוח אליו. הוסיפו איש קשר לעסקה ונסו שוב.",
  "record_sms:no_phone": "לרשומה אין מספר טלפון. הוסיפו מספר ונסו שוב.",
  "record_sms:template": "התבנית לא נמצאה. רעננו את הדף ובחרו תבנית אחרת.",
  "record_sms:channel": "אפשר לשלוח מכאן רק תבנית SMS. בחרו תבנית SMS.",
  "record_sms:type": "את סוג ההודעה הזה המערכת שולחת לבד בזמן המתאים, ולא מכרטיס הרשומה. בחרו תבנית אחרת.",
  // SGN-03 review M1: a template the system sends itself (a reminder before a document's last day, a meeting message)
  "record_message:notice_template": "את התבנית הזאת המערכת שולחת לבד בזמן המתאים, ולא מכרטיס הרשומה. בחרו תבנית אחרת.",
  // EML-02 (15 November 2026, migration card_email_fields): the template holds a field a card's message cannot fill (the
  // card's send dialog names them from the error's detail, cardFieldsErrorMessage)
  // EML-02 (owner, 15 November 2026): a marketing message's envelope needs the business's address and phone (document settings)
  "record_message:business_details": "חסרים כתובת או טלפון העסק בהגדרות המסמכים, והודעה שיווקית כוללת אותם. השלימו אותם בהגדרות, במע\"מ ופרטים למסמכים, או בחרו תבנית שירות.",
  "record_message:unfillable_field": "בתבנית יש שדה שלא מתמלא בשליחה מהכרטיס, ולכן היא לא תישלח. בחרו תבנית אחרת, או בקשו מבעלי העסק לתקן אותה.",
  "record_sms:not_sendable": "התבנית הזו לא תישלח כרגע. בדקו אותה במסך תבניות ההודעה.",
  "record_sms:collection": "תבנית גבייה נשלחת רק על ידי מי שרושם תשלומים בעסק. בחרו תבנית אחרת.",
  // SMS-06 (owner, 18 November 2026): SMS is paid from a prepaid balance; a business that never loaded one has the channel off
  "sms_balance:none": "לעסק אין עדיין יתרת SMS, ולכן שליחת SMS כבויה. אפשר לרכוש חבילת SMS ב\"הגדרות > חבילה ושימוש\" (בעלים ומנהלי מערכת).",
  "sms_grant:pack": "אפשר לטעון רק חבילה של 300, 1,000 או 5,000 מקטעים.",
  "sms_grant:cancelled": "המנוי של העסק בוטל, ולכן אי אפשר לטעון לו יתרת SMS.",
  "record_sms:rate": "שלחתם הרבה הודעות SMS בשעה האחרונה. אפשר לשלוח עד 30 בשעה. נסו שוב מאוחר יותר.",
  // SGN-02 (migration signature_documents)
  "signature_document:template": "התבנית כבר לא פעילה, או שהיא לסוג רשומה אחר. רעננו את הדף ובחרו תבנית.",
  "signature_document:unfilled": "חסרים פרטים במסמך. השלימו אותם ברשומה ושלחו שוב.",
  // (224) ב
  "signature_document:invisible": "במסמך יש תווים נסתרים (סימני כיוון או רווחים שלא רואים). מחקו אותם מהטקסט או מפרטי הרשומה ושלחו שוב.",
  "signature_document:locked_changed": "קטע נעול או פרט מהרשומה השתנה בעריכה. אפשר לערוך רק את הטקסט החופשי. לחצו \"חזרה לנוסח המקורי\" ונסו שוב.",
  "document_template:locked": "קטע נעול לא כתוב נכון. כותבים שורה ::: נעול לפני הקטע, ושורה ::: בלבד אחריו, בלי קטע בתוך קטע.",
  "signature_document:title": "הכותרת ארוכה מדי. קצרו אותה עד 120 תווים.",
  "signature_document:body": "המסמך ריק או ארוך מדי. כתבו בו טקסט, עד 30,000 תווים.",
  "signature_document:valid_days": "תוקף הקישור לא תקין. בחרו תוקף בין יום אחד ל-365 ימים.",
  // SGN-04: a signed document's validity and renewal day
  "signature_document:validity_status": "תוקף ומועד חידוש נקבעים רק למסמך שנחתם. חכו שהלקוח יחתום, ואז קבעו את התאריכים.",
  "signature_document:validity_erased": "פרטי המסמך נמחקו, אי אפשר לשנות את התאריכים שלו.",
  "signature_document:validity_date": "תאריך סוף התוקף לא יכול להיות לפני יום החתימה. בחרו תאריך מאוחר יותר.",
  "signature_document:validity_renewal": "מועד החידוש צריך להיות בין יום החתימה לסוף התוקף, ורק כשיש תאריך סוף תוקף. בחרו מועד חידוש בתוך התוקף.",
  "signature_document:closed": "המסמך כבר נחתם, בוטל או שתוקפו פג. אפשר לשלוח מסמך חדש מכרטיס הרשומה.",
  "signature_pdf:not_signed": "PDF חתום נשמר רק למסמך שהלקוח חתם עליו. שלחו את המסמך לחתימה, והקובץ יישמר אחרי החתימה.",
  "signature_pdf:invalid": "קובץ ה-PDF החתום לא נשמר. נסו שוב בעוד רגע.",
  "activity:signature_entry": "רישום של מסמך לחתימה בציר הזמן נכתב על ידי המערכת, ואי אפשר ליצור, לשנות או למחוק אותו.",
  // CAL-08 (migration meeting_types)
  "meeting_types:max": "אפשר לשמור עד 50 סוגי פגישה. מחקו סוג שלא בשימוש כדי להוסיף חדש.",
  "meeting_type:product": "השירות שנבחר כבר לא פעיל בקטלוג. בחרו שירות פעיל, או השאירו בלי שירות.",
  "meeting:type": "סוג הפגישה שנבחר כבר לא ברשימה. רעננו את הדף ובחרו שוב.",
  // CAL-10: booking pages
  "booking_page:type": "סוג הפגישה שנבחר כבר לא פעיל. בחרו סוג אחר.",
  "booking_page:user": "אפשר לקבוע תורים רק עם חבר צוות פעיל שאינו צופה. בחרו חבר צוות אחר.",
  "booking_page:questions": "יש בעיה בשאלות המקדימות: לכל שאלה צריך נוסח, עד 200 תווים. תקנו את השאלות ושמרו שוב.",
  // ADM-03 (migration org_deletion)
  "org_deletion:mfa": "כדי למחוק את העסק צריך להיכנס עם אימות דו-שלבי. הפעילו אותו ב\"החשבון שלי\", התחברו מחדש ונסו שוב.",
  "org_deletion:name": "השם שהוקלד אינו שם העסק. הקלידו את שם העסק בדיוק כפי שהוא מופיע.",
  "org_deletion:pending": "כבר אושרה מחיקה של העסק. אפשר לבטל אותה בדף הזה.",
  "org_deletion:read_only": "העסק ממתין למחיקה ונמצא במצב קריאה בלבד, ולכן אי אפשר לשנות דבר. לביטול המחיקה פנו לבעל העסק (\"הגדרות > מחיקת העסק\").",
  "org_deletion:rate": "אפשר לבקש מחיקה של העסק עד 3 פעמים ביום. נסו שוב מחר.",
  // BIZ-01 (migration business_page)
  "business_page:booking_page": "אחד מדפי קביעת התור שנבחרו כבר לא קיים. רעננו את הדף ובחרו שוב.",
  // BIZ-01 (314) ב: who gets the page's leads
  "business_page:owner": "הלידים מהדף יכולים ללכת רק לחבר צוות פעיל שאינו צופה. בחרו אדם אחר.",
  "business_page:routing": "בחרו אדם אחד או צוות אחד, לא את שניהם.",
  "form:page": "טופס הפנייה של דף העסק משתנה רק דרך הגדרות הדף. שנו אותו ב\"הגדרות > דף העסק\".",
  // BIZ-02 (migration business_cards)
  "business_card:rep": "כרטיס ביקור שייך למשתמש פעיל בעסק שאינו בהרשאת צפייה בלבד. בחרו משתמש אחר.",
  // BIZ-03 (migration qr_codes)
  "qr_code:target": "קוד QR פותח טופס אתר, דף קביעת תור או כרטיס ביקור של העסק, או קישור. בחרו אחד מהם.",
  // BIZ-03 (migration qr_targets)
  "qr_code:url": "הקישור של קוד ה-QR צריך להיות כתובת מלאה שמתחילה ב-https://, בלי שם משתמש או סיסמה. תקנו את הקישור.",
  // BIZ-03 (migration qr_external_block_writes)
  "qr_code:external_off": `צוות המערכת כיבה את הקישורים החיצוניים של העסק, ולכן אי אפשר ליצור, לשנות או להפעיל קוד שמוביל לאתר חיצוני. לבירור פנו לתמיכה: ${SUPPORT_LINE}.`,
  // SPD-07 (migration site_widgets)
  "site_widget:owner": "פניות מהכפתור באתר עוברות למשתמש פעיל בעסק שאינו בהרשאת צפייה בלבד. בחרו משתמש אחר.",
  // INT-02 (migration provider_secrets)
  "integration:status": "אי אפשר להעביר את החיבור למצב הזה. אפשר לנתק אותו, או לחבר מחדש חיבור שכבר נשמר לו סוד.",
  "integration:fixed": "אי אפשר להחליף את הספק של חיבור קיים. מחקו אותו וצרו חיבור חדש.",
  "integration:page_id": "מזהה הדף בפייסבוק הוא מספר בלבד. העתיקו אותו מהגדרות הדף בפייסבוק.",
  "integration:taken": "הדף הזה כבר מחובר לעסק אחר במקסוז",
  // CAP-11 (migration meta_lead_ads)
  "meta_lead_form:integration": "החיבור הזה לא נמצא. רעננו את הדף ונסו שוב.",
  "meta_lead_form:owner": "לידים מהטופס עוברים למשתמש פעיל בעסק שאינו בהרשאת צפייה בלבד. בחרו משתמש אחר.",
  "meta_lead_forms:max": "אפשר להגדיר עד 50 טפסים לכל דף. מחקו טופס שלא בשימוש כדי להוסיף חדש.",
  "meta_lead_form:default": "ההגדרה של כל הטפסים בדף נשארת. כדי להפסיק לקבל ממנה לידים, בטלו את הסימון \"מקבלים לידים מהטופס\".",
  "form:meta": "טופס של פייסבוק ואינסטגרם משתנה רק דרך החיבור. שנו אותו ב\"הגדרות > לידים מפייסבוק ואינסטגרם\".",
  "integration:secret_format": "לא הצלחנו לשמור את הסוד בצורה מוצפנת. נסו שוב, ואם זה חוזר, פנו לתמיכה.",
  "form:widget": "הטופס של הכפתור באתר משתנה רק דרך הגדרות הכפתור. שנו אותו ב\"הגדרות > כפתור באתר\".",
  "form:card": "הטופס של כרטיס ביקור משתנה רק דרך הכרטיס עצמו. שנו אותו ב\"הגדרות > כרטיס ביקור\".",
  "booking_page:no_hours": "אי אפשר להפעיל את הדף: לא הוגדרו שעות עבודה לנציג או לעסק, ובלי שעות אין זמנים פנויים. הגדירו שעות עבודה, או שמרו את הדף כשהוא כבוי.",
  // CON-03 follow-up: the roles of a contact on a deal
  // TASK-08
  "activity_types:max": "אפשר לשמור עד 50 סוגים. מחקו סוג שלא בשימוש כדי להוסיף חדש.",
  "activity_type:invalid": "הסוג שנבחר כבר לא ברשימה, או שאינו מתאים. רעננו את הדף ובחרו סוג אחר.",
  "deal_contact_roles:max": "אפשר לשמור עד 20 תפקידים. מחקו תפקיד שלא בשימוש כדי להוסיף חדש.",
  "deal_contact_role:invalid": "התפקיד שנבחר כבר לא ברשימה. רעננו את הדף ובחרו שוב.",
  // CAL-09 (migration meeting_series)
  "meeting_series:invalid": "לא הצלחנו לקבוע את הסדרה. בדקו את מספר הפגישות (2 עד 52) ונסו שוב.",
  // CON-04 (migration israeli_ids)
  "tax_id:invalid": "מספר ח.פ. או עוסק מורשה אינו תקין. בדקו את 9 הספרות.",
  // CON-04, a company outside Israel (migration foreign_company_number)
  "tax_id:invalid_foreign": "מספר הרישום אינו תקין. אפשר 2 עד 30 תווים: אותיות באנגלית, ספרות, רווח, מקף, נקודה ולוכסן. תקנו את המספר.",
  // CON-02 (migration record_types)
  "record_type:invalid": "יש לבחור סוג מהרשימה. אם הרשימה השתנתה, רעננו את הדף.",
  "record_types:max": "אפשר לשמור עד 50 סוגים. מחקו סוג שלא בשימוש כדי להוסיף חדש.",
  // USR-01 (migration profile_fields, trigger profiles_check)
  "profile:full_name": "השם ארוך מדי: אפשר עד 120 תווים. קצרו את השם.",
  "profile:phone": "מספר הטלפון אינו תקין. בדקו את המספר ונסו שוב.",
  "profile:locale": "השפה שנבחרה אינה נתמכת. בחרו שפה מהרשימה.",
  "profile:timezone": "אזור הזמן הזה אינו נתמך. בחרו עיר אחרת באותו אזור זמן.",
  "org:timezone": "אזור הזמן שנבחר לעסק אינו מוכר. בחרו אזור זמן מהרשימה.",
  // MSG-02 (114) א (trigger org_document_settings_email_latin)
  "document_settings:email_latin": BUSINESS_EMAIL_LATIN,
  "org:website": "אי אפשר להשתמש בכתובת הזו כאתר העסק: היא סיומת כללית, אתר משותף או קיצור קישורים. כתבו את הכתובת של האתר שלכם, למשל biz.co.il או החנות שלכם ב-wixsite.com.",
  "profile:avatar": "התמונה לא נשמרה. העלו אותה שוב.",
  "branding:logo": "הלוגו לא נשמר. העלו אותו שוב.",
  // PRK-06 (trigger org_privacy_settings_check)
  "privacy_officer:member": "אחראי הפרטיות צריך להיות משתמש פעיל בעסק. בחרו משתמש אחר.",
  // PRK-02 (trigger privacy_requests_check; privacy_request_submit)
  "privacy_request:closed": "הבקשה כבר נסגרה, ואי אפשר לשנות אותה. אם האדם פונה שוב, שלחו לו את הקישור לבקשות שב\"הגדרות > בקשות פרטיות\", כדי שיגיש בקשה חדשה.",
  "privacy_request:verified": "אימות הזהות כבר סומן, ואי אפשר לשנות אותו.",
  "privacy_request:verify_method": "יש לבחור איך אומתה הזהות.",
  "privacy_request:not_verified": "קודם מסמנים שהזהות אומתה, ואז מטפלים בבקשה. סמנו איך אומתה הזהות.",
  "privacy_request:refusal_reason": "סיבה נכתבת רק כשדוחים בקשה, ובדחייה היא חובה. כתבו סיבה לדחייה, או מחקו אותה אם הבקשה לא נדחית.",
  "privacy_request:link": "אפשר לקשר רק רשומה פעילה של העסק. בחרו רשומה אחרת.",
  "privacy_request:invalid": "יש לתקן את הפרטים ולשלוח שוב.",
  // FLD-05 (apply_industry_template)
  "template:unknown": "התבנית הזו לא קיימת. רעננו את הדף ובחרו תבנית מהרשימה.",
  // REC-02 (trigger activities_notify_mentions)
  "mention:forbidden": "אפשר לאזכר רק מי שרשאי לראות את הרשומה. הסירו את האזכור ונסו שוב.",
  "mention:too_many": `אפשר לאזכר עד ${MENTION_MAX} אנשים בהערה אחת. הסירו חלק מהאזכורים.`,
  // CON-01 (trigger contact_channels_payload_check)
  "contact_channel:primary": "המספר או הכתובת כבר רשומים כראשיים של איש הקשר. אין צורך להוסיף אותו שוב.",
  "contact_channel:max": "אפשר לשמור עד 10 טלפונים נוספים ו-10 אימיילים נוספים לאיש קשר. מחקו אחד כדי להוסיף חדש.",
  // CON-05 (trigger contact_companies_check)
  "contact_company:primary": "את החברה הראשית לא מסירים מכאן. החליפו או הסירו אותה בעריכת הפרטים של איש הקשר.",
  "contact_company:max": "אפשר לקשר איש קשר לעד 50 חברות. הסירו קישור לחברה כדי להוסיף חדש.",
  // TASK-06 (migration task_checklists)
  "task_checklist:max": "אפשר עד 100 שלבים במשימה אחת. מחקו שלב כדי להוסיף חדש.",
  "checklist_templates:max": "אפשר לשמור עד 50 תבניות של רשימת תיוג. מחקו תבנית שלא בשימוש כדי להוסיף חדשה.",
  // LIB-01: the content library
  "library_categories:max": "אפשר לשמור עד 50 קטגוריות בספריית התוכן. מחקו קטגוריה שלא בשימוש כדי להוסיף חדשה.",
  "library_items:max": "אפשר לשמור עד 1,000 פריטים בספריית התוכן. מחקו פריטים ישנים כדי להוסיף חדשים.",
  "library:file_kind": "אפשר לצרף קובץ רק לפריט מסוג קובץ בספריית התוכן. צרו פריט מסוג קובץ.",
  // CON-06 (trigger contact_relations_check, contact_relation_types_cap)
  "contact_relation:exists": "הקשר הזה כבר רשום בין שני אנשי הקשר. רעננו את הדף כדי לראות אותו.",
  "contact_relation:type": "סוג הקשר הזה כבר לא ברשימה. בחרו סוג אחר.",
  "contact_relation:max": "אפשר לשמור עד 50 קשרים לאיש קשר. מחקו קשר כדי להוסיף חדש.",
  "contact_relation:lead_type": "ליד נרשם רק כמי שהפנה איש קשר. בחרו את סוג הקשר של הפניה.",
  "contact_relation_types:max": "אפשר לשמור עד 20 סוגי קשר. מחקו סוג שלא בשימוש כדי להוסיף חדש.",
  // CNS-01, CNS-03 (trigger consents_prepare, guard consents_guard)
  "consent:subject": "הסכמה נרשמת לליד אחד או לאיש קשר אחד. רעננו את הדף ונסו שוב.",
  // owner's rules of 13 October 2026 (trigger consents_prepare)
  "consent:erasure_block": "האדם ביקש למחוק את פרטיו. רק הסכמה חדשה שהוא נותן בעצמו בטופס מבטלת את החסימה.",
  "consent:optout_locked": "האדם ביקש לא לקבל דיוור. רק הסכמה חדשה שהוא נותן בטופס, או ביטול של בעלים או מנהל מערכת עם מקור, מבטלים את זה.",
  "consent:lift_admin": "רק בעלים או מנהל מערכת יכולים לבטל הסרה מדיוור. בקשו מאחד מהם.",
  // a person's request after a completed erasure (function audit_erase_request)
  "erase:no_address_left": 'הפרטים של הרשומה כבר נמחקו, ולכן אין טלפון או אימייל לרשום ברשימת "לא לפנות". אם האדם פונה שוב, אפשר להוסיף אותו לרשימה בבקשה חדשה.',
  "consent:address_blocked": "אי אפשר לרשום הסכמה לכתובת הזאת. רק הסכמה שהאדם נותן בעצמו בטופס עם תיבת הסכמה תפתח אותה.",
  "consent:lift_nothing": "אין כאן הסרה מדיוור לבטל. אפשר לרשום הסכמה רגילה.",
  "consent:lift_note": "לביטול הסרה בחרו מקור וכתבו הערה קצרה.",
  "consent:method": "צריך לכתוב איך התקבלה ההסכמה. כתבו את זה ושמרו שוב.",
  "consent:no_address": "אין ברשומה טלפון או אימייל לערוץ הזה. הוסיפו אותו קודם, ואז רשמו את ההסכמה.",
  "consent:append_only": "אי אפשר לשנות רישום הסכמה קיים. אפשר לרשום מצב חדש.",
  // CNS-06 (consents_prepare; public.consent_blocklist_add / _remove; guard consent_blocklist_guard)
  "consent:blocklisted": "הכתובת ברשימת החסימה של העסק, ולכן אי אפשר לרשום לה הסכמה. אפשר להסיר אותה מהרשימה ב\"הגדרות > רשימת חסימה לדיוור\".",
  "consent_blocklist:channel": "יש לבחור ערוץ מהרשימה.",
  // PRV-01 (public.lead_retention_preview / _set / _keep)
  "retention:months": "מספר החודשים צריך להיות בין 6 ל-120. בחרו מספר בטווח הזה.",
  "retention:confirm": "קודם בודקים כמה רשומות יושפעו, ואז מאשרים. לחצו על הבדיקה, ואחריה אשרו.",
  "retention:not_listed": "הרשומה כבר לא ברשימה של הסבב הזה. אם היא כבר הועברה לסל המחזור, אפשר לשחזר אותה משם.",
  "consent_blocklist:reason": "יש לבחור סיבה מהרשימה.",
  "consent_blocklist:removed_reason": "יש לבחור למה מסירים את הכתובת מהרשימה.",
  "consent_blocklist:empty": "יש להקליד טלפון או אימייל אחד לפחות.",
  "consent_blocklist:too_many": "אפשר להוסיף עד 500 כתובות בבת אחת. חלקו את הרשימה ונסו שוב.",
  "consent_blocklist:max": "רשימת החסימה מלאה (100,000 כתובות). הסירו כתובות שכבר לא צריכות להיות בה.",
  "consent_blocklist:gone": "הכתובת כבר הוסרה מהרשימה. רעננו את הדף.",
  "consent_blocklist:append_only": "אי אפשר לשנות רישום ברשימת החסימה. אפשר להסיר את הכתובת ולהוסיף אותה מחדש.",
  // CNS-06 answer 4: the note of an entry
  "consent_blocklist:note": "ההערה ארוכה מדי: עד 200 תווים. קצרו אותה.",
  // CNS-05 (import_jobs_consent_check, public.import_record_consents)
  "import_consent:note": "כשמייבאים הסכמות צריך לבחור איך התקבלו ולכתוב פרטים על המקור. בחרו וכתבו, ונסו שוב.",
  "import_consent:entity": "הסכמות לדיוור מייבאים רק עם לידים או אנשי קשר. הסירו את עמודת ההסכמה מהייבוא הזה.",
  "import_consent:undeclared": "כשמייבאים עמודת הסכמה צריך לבחור איך התקבלו ההסכמות. התחילו את הייבוא מחדש ובחרו.",
  "import_consent:too_many": "נשלחו יותר מדי הסכמות בבת אחת. נסו שוב.",
  // GAP-12: history in an import
  "import:original_date": "תאריך היצירה המקורי צריך להיות תאריך בין 1990 להיום. תקנו את התאריך בקובץ.",
  "import:original_date_fixed": "תאריך היצירה המקורי נכתב רק בייבוא, ואי אפשר לשנות אותו.",
  "import_note:too_many": "נשלחו יותר מדי הערות בבת אחת. נסו שוב.",
  "import_note:items": "ההערות שנשלחו אינן תקינות. נסו שוב.",
  // CAL-13: the meetings card asks about at most 200 meetings at once
  "meeting_order_draft:too_many": "יותר מדי פגישות בבת אחת. רעננו את הדף.",
  // WAB-06: the share flow always sends the mark; a direct write without it
  "share_note:mark": "הערת שיתוף מתחילה בשורה \"שותף מהטלפון\". נסו לשתף שוב.",
  // WAB-07: an imported WhatsApp chat
  "whatsapp_import:body": "השיחה ריקה או ארוכה מדי לרשומה אחת. ייצאו מ-WhatsApp חלק קצר יותר של השיחה.",
  "whatsapp_import:mention": "אי אפשר לתייג עובדים בשיחה מיובאת. הסירו את התיוגים.",
  "whatsapp_import:occurred_at": "מועד השיחה בקובץ אינו תקין. ייצאו את השיחה שוב מ-WhatsApp.",
  "whatsapp_import:meta": "פרטי השיחה אינם תקינים. נסו לייצא אותה שוב.",
  // CON-07: triggers companies_parent_check / companies_parent_tree
  "company:parent_invalid": "אי אפשר לשייך לחברה הזו: היא נמחקה, נמצאת בסל המחזור או שאין לכם גישה אליה. בחרו חברה אחרת.",
  "company:parent_cycle": "אי אפשר לשייך חברה לעצמה או לחברה שנמצאת תחתיה. בחרו חברה אחרת.",
  "company:parent_depth": "מבנה החברות עמוק מדי: אפשר עד 10 רמות של חברות ששייכות זו לזו. שייכו לחברה ברמה גבוהה יותר.",
  // USR-04 (function sample_data_add)
  "sample:exists": "נתוני הדוגמה כבר נמצאים במערכת. אפשר למחוק אותם ולהוסיף מחדש.",
  "sample:changed": "אחת מרשומות הדוגמה השתנתה בזמן המחיקה. נסו שוב: רשומות ששיניתם לא נמחקות.",
  "sample:no_status": "אין סטטוס פתוח ללידים. הוסיפו סטטוס ב\"הגדרות > סטטוסים ומקורות\" ונסו שוב.",
};

// Owner (346) ב: everyone who changes their own role, seat or status is told to ask the owner; the owner, who gets the same
// database message, is pointed to transferring ownership instead (ownRoleRefusal() in the users actions picks it).
export const OWN_ROLE_MESSAGE = "אי אפשר לשנות את התפקיד או את הסטטוס של עצמך. בקשו מהבעלים של העסק לעשות את זה.";
export const OWN_ROLE_OWNER_MESSAGE = "אי אפשר לשנות את התפקיד או את הסטטוס של עצמך. כדי להעביר את הבעלות: הגדרות > משתמשים > העברת בעלות.";
/** True when a database error is the "you cannot change your own role, seat or status" refusal. */
export function isOwnRoleRefusal(error: unknown): boolean {
  const message = typeof error === "object" && error !== null && "message" in error ? String((error as { message: unknown }).message) : "";
  return /cannot change your own role/i.test(message);
}

// P0001 raised without a hint: recognised by the (stable) English message.
const RAISED_MESSAGES: Array<[RegExp, string]> = [
  [/already converted/i, "הליד כבר הומר. רעננו את הדף כדי לראות את איש הקשר והעסקה שנוצרו ממנו."],
  [/no open stage/i, "אין בתהליך המכירה שלב פתוח לשים בו את העסקה. הוסיפו שלב פתוח ב\"הגדרות > תהליכי מכירה\"."],
];

// Exceptions our own functions and triggers raise with other codes, recognised
// by their (stable) English message. Checked before the generic code mapping.
const OWN_MESSAGES: Array<[RegExp, string]> = [
  [/only the owner can (change|remove) another admin/i, "רק הבעלים יכול לשנות או להסיר מנהל מערכת אחר. בקשו מהבעלים לעשות את זה."],
  [/only the owner can (make someone|invite) an admin/i, "רק הבעלים יכול למנות מנהל מערכת. בקשו מהבעלים לעשות את זה."],
  [/cannot change your own role/i, OWN_ROLE_MESSAGE],
  [/owner cannot be (removed|suspended)|ownership changes only/i, "אי אפשר לשנות או להסיר את הבעלים. הבעלים עצמו יכול להעביר את הבעלות: אפשר לעשות את זה ב\"הגדרות > משתמשים\"."],
  [/already a member/i, "המשתמש כבר חבר בעסק. אפשר לשנות את התפקיד שלו ב\"הגדרות > משתמשים\"."],
  [/invitation is invalid or has expired/i, "ההזמנה אינה בתוקף. בקשו ממי שהזמין אתכם לשלוח הזמנה חדשה."],
  [/invitation was sent to a different email/i, "ההזמנה נשלחה לכתובת אימייל אחרת. התחברו עם החשבון של הכתובת שאליה נשלחה ההזמנה."],
  [/new owner must be an active member/i, "הבעלים החדש צריך להיות משתמש פעיל עם מושב מלא. בחרו משתמש כזה."],
  [/invalid email address/i, "כתובת האימייל אינה תקינה. בדקו את הכתובת ונסו שוב."],
  // REC-05: trigger activities_edit_window (hint note:edit_window)
  [/note edit window closed/i, "אפשר לערוך הערה רק ב-24 השעות הראשונות. אחרי זה רק בעלים או מנהל מערכת יכולים לערוך אותה. אפשר להוסיף הערה חדשה."],
  // REC-01: trigger activities_edit_window (hint note:pin_only), a team manager on a colleague's entry
  [/note pin only/i, "אפשר לנעוץ את הרשומה הזו, אבל רק מי שכתב אותה, בעלים או מנהל מערכת יכולים לערוך אותה. אפשר להוסיף הערה חדשה."],
  // RVW-1: trigger activities_verify_meeting_entry (hint meeting:entry); the app never sends the key
  [/meeting entry link is set by the server/i, "את הקישור לפגישה המערכת קובעת. אי אפשר לשנות אותו. רעננו את הדף ונסו שוב."],
  // CAL-01: trigger meetings_check_links
  [/meeting linked to a record the user cannot see/i, "אי אפשר לקשר את הפגישה לרשומה שאין לכם גישה אליה. בחרו רשומה אחרת."],
  [/meeting organizer must be an active member/i, "מארגן הפגישה צריך להיות משתמש פעיל בעסק. בחרו מארגן אחר."],
  // CAL-07, GAP-01: hint org:suspended (a suspended, cancelled or deleted organization)
  [/the organization is not active/i, `העסק אינו פעיל כרגע. לבירור פנו לתמיכה: ${SUPPORT_LINE}.`],
  [/not allowed to change the meeting organizer/i, "רק מי שמארגן את הפגישה, מי שקבע אותה, בעלי העסק ומנהלי המערכת יכולים לקבוע מי מארגן אותה. בקשו מאחד מהם."],
];

const AUTH_MESSAGES: Record<string, string> = {
  invalid_credentials: "האימייל או הסיסמה שגויים. בדקו ונסו שוב, או לחצו על \"שכחתי סיסמה\".",
  email_not_confirmed: "כתובת האימייל עוד לא אומתה. חפשו את הודעת האימות בתיבת הדואר.",
  user_already_exists: "כבר קיים חשבון עם כתובת האימייל הזו. אפשר להתחבר.",
  email_exists: "כבר קיים חשבון עם כתובת האימייל הזו. אפשר להתחבר.",
  weak_password: "הסיסמה חלשה מדי, או שהיא הופיעה בדליפת מידע מוכרת. בחרו סיסמה אחרת, ארוכה יותר.",
  same_password: "הסיסמה החדשה זהה לקודמת. בחרו סיסמה אחרת.",
  email_address_invalid: "כתובת האימייל אינה תקינה. בדקו את הכתובת ונסו שוב.",
  signup_disabled: `ההרשמה סגורה כרגע. נסו שוב מאוחר יותר, או פנו לתמיכה: ${SUPPORT_LINE}.`,
  user_banned: `החשבון חסום. לבירור פנו לתמיכה: ${SUPPORT_LINE}.`,
  over_request_rate_limit: "יותר מדי ניסיונות. המתינו דקה ונסו שוב.",
  over_email_send_rate_limit: "נשלחו יותר מדי הודעות אימייל. המתינו כמה דקות ונסו שוב.",
  session_not_found: SESSION_EXPIRED,
  session_expired: SESSION_EXPIRED,
  refresh_token_not_found: SESSION_EXPIRED,
  flow_state_not_found: "קישור האימות אינו תקף עוד. בקשו קישור חדש.",
  flow_state_expired: "קישור האימות פג. בקשו קישור חדש.",
  otp_expired: "קישור האימות פג. בקשו קישור חדש.",
  insufficient_aal: "כדי לשנות את זה צריך קודם להזין את קוד האימות הדו-שלבי. התנתקו, התחברו שוב והזינו את הקוד.",
  reauthentication_needed: "מטעמי אבטחה צריך להתחבר מחדש לפני שינוי הסיסמה. התנתקו, התחברו שוב ושנו את הסיסמה.",
  mfa_verification_failed: "הקוד לא התאים. נסו את הקוד הבא באפליקציה.",
  bad_code_verifier: "קישור האימות נפתח בדפדפן אחר מזה שבו נרשמתם. פתחו אותו באותו דפדפן.",
};

function asErrorLike(error: unknown): ErrorLike | null {
  if (typeof error !== "object" || error === null) {
    return null;
  }
  return error as ErrorLike;
}

const UNIQUE_VALUE_TAKEN = "אחד הערכים כבר קיים ברשומה אחרת, והשדה מוגדר כייחודי. בדקו את הערך, או חפשו את הרשומה הקיימת.";

/** True for a refusal of a custom field marked unique (FLD-07), with or without the field's name. */
export function isUniqueFieldClash(error: unknown): boolean {
  const e = asErrorLike(error);
  if (!e || e.code !== "23505") return false;
  return (e.hint ?? "").trim() === "custom_field:unique" || /custom_unique_values_value/.test(e.message ?? "");
}

/**
 * Lead conversion (convert_lead) refused because a value carried to the new contact or deal is
 * already taken there (FLD-07): the clash is on the records the conversion creates, not on the lead.
 */
export function conversionErrorMessage(error: unknown, fallback: string): string {
  if (isUniqueFieldClash(error)) {
    const e = asErrorLike(error);
    const label = (e?.details ?? e?.detail ?? "").trim();
    const field = (e?.hint ?? "").trim() === "custom_field:unique" && label ? `בשדה "${label}" ` : "";
    return `הערך ${field}כבר קיים ברשומה אחרת, והשדה מוגדר כייחודי, ולכן אי אפשר להעביר אותו לאיש הקשר או לעסקה שנוצרים בהמרה. שנו את הערך בליד ונסו שוב.`;
  }
  return dbErrorMessage(error, fallback);
}

/**
 * FLD-07 (migration field_settings): custom field settings. The field's label, or a
 * number of records, travels in the error's detail (the label is the business's own
 * text, shown to its members anyway).
 */
export function customFieldMessage(error: unknown): string | null {
  const e = asErrorLike(error);
  if (!e) return null;
  const detail = (e.details ?? e.detail ?? "").trim();
  // two people saving the same value at the same moment: the constraint itself answers, without the field's name
  if (e.code === "23505" && !e.hint && /custom_unique_values_value/.test(e.message ?? "")) {
    return UNIQUE_VALUE_TAKEN;
  }
  switch ((e.hint ?? "").trim()) {
    case "custom_field:unique":
      return detail
        ? `הערך בשדה "${detail}" כבר קיים ברשומה אחרת, והשדה מוגדר כייחודי. בדקו את הערך, או חפשו את הרשומה הקיימת.`
        : UNIQUE_VALUE_TAKEN;
    case "custom_field:read_only":
      return detail
        ? `השדה "${detail}" לקריאה בלבד: אחרי שמולא אי אפשר לשנות או למחוק אותו. רעננו את הדף כדי לראות את הערך שנשמר.`
        : "אחד השדות לקריאה בלבד: אחרי שמולא אי אפשר לשנות או למחוק אותו. רעננו את הדף כדי לראות את הערך שנשמר.";
    case "custom_field:unique_existing": {
      const records = Number(detail);
      const count = Number.isInteger(records) && records > 0 ? `${records.toLocaleString("he-IL")} רשומות` : "כמה רשומות";
      return `אי אפשר להגדיר את השדה כייחודי: ${count} חולקות ערך עם רשומה אחרת. תקנו או מזגו אותן, ונסו שוב.`;
    }
    case "custom_field:unique_type":
      return "אפשר להגדיר כייחודי רק שדה מסוג טקסט קצר, מספר, אימייל, טלפון, קישור, תעודת זהות או ח.פ. בטלו את הסימון \"ייחודי\" בשדה הזה.";
    case "custom_field:unique_default":
      return "לשדה ייחודי אין ערך ברירת מחדל, כי כל רשומה חדשה הייתה מקבלת אותו ערך. מחקו את ערך ברירת המחדל, או בטלו את הסימון \"ייחודי\".";
    case "custom_field:default":
      return "ערך ברירת המחדל אינו מתאים לסוג השדה או לאפשרויות שלו. אם הסרתם אפשרות, בחרו ברירת מחדל אחרת קודם.";
    // FLD-06 part B (migration field_types_part_b): the field's label travels in the detail
    case "custom_field:record_link":
      return detail
        ? `הרשומה שנבחרה בשדה "${detail}" לא נמצאה, נמצאת בסל המחזור או שאין לכם גישה אליה. בחרו רשומה אחרת.`
        : "הרשומה המקושרת לא נמצאה, נמצאת בסל המחזור או שאין לכם גישה אליה. בחרו רשומה אחרת.";
    case "custom_field:file":
      return detail
        ? `הקובץ של השדה "${detail}" לא נמצא או שעדיין לא סיים לעלות. העלו אותו שוב.`
        : "הקובץ של השדה לא נמצא או שעדיין לא סיים לעלות. העלו אותו שוב.";
    // FLD-09 (migration conditional_fields)
    case "custom_field:condition":
      return "אי אפשר לשמור את התנאי: השדה הקובע צריך להיות שדה פעיל אחר, בלי תנאי משלו, והערך צריך להתאים לו. רעננו את הדף ונסו שוב.";
    default:
      return null;
  }
}

function looksLikeNetworkFailure(error: ErrorLike): boolean {
  const text = `${error.name ?? ""} ${error.message ?? ""}`;
  return (
    error.name === "AuthRetryableFetchError" ||
    /fetch failed|failed to fetch|networkerror|ECONNREFUSED|ENOTFOUND|ETIMEDOUT/i.test(text)
  );
}

/** Hebrew message for an error returned by a table query or an RPC call. */
/** The Hebrew message of a plan hint (`feature:<key>` or `limit:<key>`), for screens that explain a lock up front. */
export function planHintMessage(hint: string): string | undefined {
  return LIMIT_MESSAGES[hint];
}

/** DOC-14 (owner (412) א): a credit recorded by hand above what is left of the provider's original. */
export function creditHandOverMessage(leftAgorot: number): string {
  return `סכום הזיכוי גדול ממה שנשאר לזכות במסמך המקורי, כולל זיכויים שממתינים לספק. אפשר לזכות עד ${formatMoney(leftAgorot)} בחשבונית הזו. תקנו את הסכום ונסו שוב.`;
}

export function dbErrorMessage(error: unknown, fallback: string = GENERIC_ERROR): string {
  const e = asErrorLike(error);
  if (!e) {
    return fallback;
  }
  const code = e.code ?? "";

  const fieldMessage = customFieldMessage(e);
  if (fieldMessage) {
    return fieldMessage;
  }

  if (code === "P0001") {
    const hint = (e.hint ?? "").trim();
    // DOC-14, owner (412) א: a hand credit above what is left names what is left (agorot in the detail)
    if (hint === "invoice_credit:hand_over") {
      const left = (e.details ?? e.detail ?? "").trim();
      if (/^\d{1,16}$/.test(left)) return creditHandOverMessage(Number(left));
    }
    if (hint in LIMIT_MESSAGES) {
      return LIMIT_MESSAGES[hint];
    }
    if (hint.startsWith("limit:")) {
      return "הגעתם למגבלת החבילה. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.";
    }
    if (hint.startsWith("feature:")) {
      return "היכולת הזו אינה כלולה בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.";
    }
    const message = e.message ?? "";
    for (const [pattern, text] of RAISED_MESSAGES) {
      if (pattern.test(message)) {
        return text;
      }
    }
    return fallback;
  }

  if (needsSecondStep(e)) {
    return SECOND_STEP_REQUIRED;
  }

  const ownMessage = OWN_MESSAGES.find(([pattern]) => pattern.test(e.message ?? ""));
  if (ownMessage) {
    return ownMessage[1];
  }

  switch (code) {
    case "42501":
      return NO_PERMISSION;
    case "P0002":
    case "PGRST116":
      return NOT_FOUND;
    case "23505":
      return "כבר קיימת רשומה כזו. בדקו את הפרטים, או חפשו את הרשומה הקיימת.";
    case "23503":
      return "אחד הערכים שנבחרו כבר לא קיים. רעננו את הדף ונסו שוב.";
    case "23514":
    case "23502":
    case "22023":
    case "22P02":
      return "חלק מהפרטים חסרים או לא תקינים. בדקו את הטופס ונסו שוב.";
    case "28000":
    case "PGRST301":
    case "PGRST302":
      return SESSION_EXPIRED;
    default:
      break;
  }

  if (looksLikeNetworkFailure(e)) {
    return NETWORK_ERROR;
  }
  return fallback;
}

/** Hebrew message for an error returned by supabase.auth.* */
export function authErrorMessage(error: unknown, fallback: string = GENERIC_ERROR): string {
  const e = asErrorLike(error);
  if (!e) {
    return fallback;
  }
  const code = e.code ?? "";
  if (code in AUTH_MESSAGES) {
    return AUTH_MESSAGES[code];
  }
  if (looksLikeNetworkFailure(e)) {
    return NETWORK_ERROR;
  }
  if (e.status === 429) {
    return AUTH_MESSAGES.over_request_rate_limit;
  }
  return fallback;
}

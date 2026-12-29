// EML-06, owner's answer (782) א (16 December 2026): open and click counts of the emails the business sends its customers.
// Owner (810) ב (21 December 2026): from the basic plan up (plan key `email_tracking`); (809) א was opens only; owner (1058) ב
// (29 December 2026): card emails count clicks by the campaign rule (the same closed list and own-site switch).
// Off by default, counts only, no IP; a business that switches it on is told it processes personal data. DRAFT wording until
// the lawyer edits it.

/** Owner (810) ב: the plan key of open counts (basic and up). */
export const EMAIL_TRACKING_FEATURE = "email_tracking";

export const EMAIL_TRACKING_TEXTS = {
  title: "מעקב פתיחות באימייל",
  label: "לספור פתיחות באימיילים ללקוחות",
  // owner (809) א: opens only; the links the business writes are never wrapped in tracking links. Owner (990) א: campaign
  // emails are counted too (and the subject test decides by their opens); owner (1028) א: and a campaign's clicks on the
  // business's closed list of links
  intro:
    "כשהמעקב פעיל, המערכת מוסיפה לכל אימייל ללקוח מכרטיס הרשומה, ולכל אימייל של קמפיין, תמונה שקופה קטנה. כך מופיע ברשימת האימיילים שבכרטיס אם האימייל נפתח ומתי, ובקמפיין עם בדיקת נושא הנושא שזוכה נבחר לפי הפתיחות. הקישורים שכתבתם באימייל נשארים כמו שהם, חוץ מקישורים מהרשימה שבכרטיס שלמטה, שעוברים דרך המערכת גם באימייל מכרטיס הרשומה וגם באימייל של קמפיין. נשמרים רק מספרים וזמנים: בלי כתובת IP, בלי פרטי המכשיר ובלי עוגיות.",
  privacy:
    "שימו לב: זה עיבוד של מידע אישי על הלקוחות שלכם (מתי הם פתחו אימייל). לפני שמפעילים, עדכנו את מדיניות הפרטיות של העסק שלכם ותארו בה את המעקב.",
  accuracy:
    "הספירה היא רמז ולא הוכחה: יש תוכנות דואר שטוענות את התמונה בעצמן (ואז אימייל נספר כנפתח גם אם לא נקרא), ויש שחוסמות תמונות (ואז פתיחה לא נספרת).",
  off: "כשמכבים, המערכת מפסיקה מיד לספור, גם באימיילים שכבר נשלחו.",
  draft: "נוסח טיוטה, עד לבדיקה משפטית.",
  // owner (810) ב: the plan key `email_tracking` (basic and up)
  notInPlan: "זמין מחבילה בסיסית",
  notInPlanOn: "החבילה הנוכחית לא כוללת מעקב פתיחות, ולכן כרגע לא נספר דבר. אפשר לכבות את המתג.",
} as const;

/** The card's line for an email's counts (null = nothing counted). */
export function emailTrackingLine(opens: number, clicks: number): string | null {
  const parts: string[] = [];
  if (opens > 0) parts.push(opens === 1 ? "נפתח" : `נפתח ${opens} פעמים`);
  if (clicks > 0) parts.push(clicks === 1 ? "הקליקו על קישור" : `הקליקו ${clicks} פעמים`);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** The later of the last open and the last click (null = neither). */
export function lastTrackedAt(lastOpenedAt: string | null, lastClickedAt: string | null): string | null {
  if (!lastOpenedAt) return lastClickedAt;
  if (!lastClickedAt) return lastOpenedAt;
  return Date.parse(lastClickedAt) > Date.parse(lastOpenedAt) ? lastClickedAt : lastOpenedAt;
}

/** CMP-03, owner (1028) א, and owner (1058) ב (card emails by the same rule): the links whose clicks are counted (DRAFT wording). */
export const CAMPAIGN_CLICK_TEXTS = {
  title: "הקלקות על קישורים",
  intro:
    "באימייל של קמפיין ובאימייל מכרטיס הרשומה נספרות הקלקות רק על קישורים שברשימה הזו. הקישור עובר דרך המערכת ומוביל תמיד לכתובת השמורה. דף תשלום ודף עדכון כרטיס לא נספרים לעולם. נשמרים רק מספרים: כמה פעמים הקליקו, בלי כתובת IP, בלי פרטי המכשיר ובלי עוגיות.",
  trackingOff: "מעקב הפתיחות באימייל כבוי, ולכן כרגע לא נספרות גם הקלקות.",
  site: "לספור הקלקות על קישורים לאתר של העסק",
  siteHint: "לפי כתובת האתר בפרטי העסק, כולל כל העמודים שבו.",
  links: "קישורים נוספים שנספרים",
  linksHint: (max: number) => `קישור אחד בכל שורה, מתחיל ב-https://. עד ${max} קישורים. נספר רק קישור שמופיע בדיוק כך.`,
} as const;

// EML-06, owner's answer (782) א (16 December 2026): open and click counts of the emails the business sends its customers.
// Off by default, counts only, no IP; a business that switches it on is told it processes personal data. DRAFT wording until
// the lawyer edits it.

export const EMAIL_TRACKING_TEXTS = {
  title: "מעקב פתיחות והקלקות באימייל",
  label: "לספור פתיחות והקלקות באימיילים ללקוחות",
  intro:
    "כשהמעקב פעיל, המערכת מוסיפה לכל אימייל ללקוח תמונה שקופה קטנה, וקישור חיצוני באימייל (למשל קישור לביקורת) עובר דרך כתובת של המערכת. כך מופיע ברשימת האימיילים שבכרטיס אם האימייל נפתח ואם הקליקו על קישור, ומתי. נשמרים רק מספרים וזמנים: בלי כתובת IP, בלי פרטי המכשיר ובלי עוגיות.",
  privacy:
    "שימו לב: זה עיבוד של מידע אישי על הלקוחות שלכם (מתי הם פתחו אימייל והקליקו). לפני שמפעילים, עדכנו את מדיניות הפרטיות של העסק שלכם ותארו בה את המעקב.",
  accuracy:
    "הספירה היא רמז ולא הוכחה: יש תוכנות דואר שטוענות את התמונה בעצמן (ואז אימייל נספר כנפתח גם אם לא נקרא), ויש שחוסמות תמונות (ואז פתיחה לא נספרת).",
  off: "כשמכבים, המערכת מפסיקה מיד לספור, גם באימיילים שכבר נשלחו.",
  draft: "נוסח טיוטה, עד לבדיקה משפטית.",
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

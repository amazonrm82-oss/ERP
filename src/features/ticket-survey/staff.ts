// TKT-05: the staff-facing words of a closed ticket's satisfaction survey (Hebrew; the customer page has its own texts).

export const SURVEY_SKIP_TEXTS: Record<string, string> = {
  off: "הסקר כבוי בהגדרות העסק",
  exists: "סקר כבר נשלח לפנייה הזו",
  no_customer: "לפנייה אין לקוח",
  channel: "הפנייה לא הגיעה באימייל, בטופס או בטלפון",
  no_address: "אין ללקוח כתובת או טלפון בערוץ שבו פנה",
  blocked: "הכתובת חסומה לשליחה",
  no_english_template: "חסרה תבנית סקר באנגלית ללקוח שמעדיף אנגלית",
  no_template: "אין תבנית סקר פעילה בערוץ הזה",
  unavailable: "שליחת ההודעות לא פעילה כרגע",
};

export const SURVEY_SETTING_LABEL = "סקר שביעות רצון בסגירת פנייה";

export const SURVEY_SETTING_HINT =
  "כשפנייה נסגרת בפעם הראשונה, הלקוח מקבל פעם אחת הודעת שירות בערוץ שבו פנה (אימייל או SMS) עם קישור לדירוג מ-1 עד 5 והערה. בלי הצעה ובלי קישור חיצוני. הנוסח טיוטה עד שעורך הדין יאשר.";

export function surveyStateText(status: { state: string; reason?: string | null } | null): string {
  if (!status) return "";
  switch (status.state) {
    case "none":
      return "לא נשלח סקר.";
    case "skipped":
      return `הסקר לא נשלח: ${SURVEY_SKIP_TEXTS[status.reason ?? ""] ?? "סיבה אחרת"}.`;
    case "queued":
      return "הסקר ממתין לשליחה.";
    case "sent":
      return "הסקר נשלח ללקוח, עוד לא ענה.";
    case "not_sent":
      return "הסקר לא נשלח.";
    case "answered":
      return "הלקוח ענה על הסקר.";
    default:
      return "";
  }
}

export const scoreText = (score: number) => `${score} מתוך 5`;

export type CustomerSurveySummary = { count: number; average: number; latest: number; latestAt: string };

/** Pure: the summary of a list of answers, newest first. */
export function surveySummary(rows: ReadonlyArray<{ score: number; responded_at: string }>): CustomerSurveySummary | null {
  if (rows.length === 0) return null;
  const sum = rows.reduce((total, row) => total + row.score, 0);
  return { count: rows.length, average: Math.round((sum / rows.length) * 10) / 10, latest: rows[0].score, latestAt: rows[0].responded_at };
}

import type { AdPlatform } from "./providers/types";

/** ADS-02 .. ADS-05: the closed lists of the mappings screen, mirrored by the constraints of migration ad_platforms. */
export const AD_PLATFORM_LABELS: Record<AdPlatform, string> = { meta: "Meta (פייסבוק ואינסטגרם)", google: "Google Ads" };
export const AD_PROVIDER_OF: Record<AdPlatform, "meta_ads" | "google_ads"> = { meta: "meta_ads", google: "google_ads" };

export const AD_TRIGGER_KINDS = ["lead_status", "deal_stage", "lead_disqualified", "deal_won"] as const;
export type AdTriggerKind = (typeof AD_TRIGGER_KINDS)[number];
export const AD_TRIGGER_LABELS: Record<AdTriggerKind, string> = {
  lead_status: "ליד עבר לסטטוס",
  deal_stage: "עסקה עברה לשלב",
  lead_disqualified: "ליד סומן כלא רלוונטי (עם הסיבה)",
  deal_won: "עסקה נסגרה בהצלחה (עם הסכום)",
};

/** The event name as the platform takes it: Latin letters, digits, space, _ and -, up to 40 (constraint ad_event_mappings_event_name). */
export const AD_EVENT_NAME = /^[A-Za-z][A-Za-z0-9 _-]{0,39}$/;
/** Suggested names (Meta's CRM funnel words); any name in the shape above is allowed. */
export const AD_EVENT_SUGGESTIONS = ["Lead", "Qualified Lead", "Meeting Scheduled", "Converted", "Disqualified Lead"] as const;

/** Why an event or a pull did not go (codes of app.ad_event_refusal / app.ad_spend_refusal and the records), in Hebrew. */
export const AD_CODE_LABELS: Record<string, string> = {
  business_off: "העסק לא פעיל",
  feature_off: "לא בחבילה",
  off: "הדיווח כבוי",
  no_provider: "החיבור לפלטפורמות עוד לא הופעל",
  mapping_off: "המיפוי כובה או שונה",
  record_gone: "הרשומה נמחקה",
  no_identifier: "אין מזהה פרסום לליד",
  stale_event: "עבר יותר מדי זמן",
  connection: "אין חשבון מחובר",
  consent: "הלקוח ביקש לא לקבל פניות",
  sensitive_mode: "העסק במצב מידע רגיש",
  no_consent: "אין הסכמה רשומה לדיוור",
  account_taken: "החשבון מחובר לעסק אחר",
  token_invalid: "הפלטפורמה לא קיבלה את הטוקן",
  rejected: "הפלטפורמה דחתה את האירוע",
  provider: "הפלטפורמה לא ענתה",
  secret_unreadable: "אי אפשר לקרוא את הטוקן השמור",
  job_ended: "השליחה הופסקה",
  invalid_rows: "הפלטפורמה החזירה נתונים לא תקינים",
};

export function adCodeLabel(code: string | null | undefined): string {
  if (!code) return "";
  return AD_CODE_LABELS[code] ?? "סיבה אחרת";
}

export const AD_STATE_LABELS: Record<string, string> = { queued: "ממתין", sent: "נשלח", refused: "לא נשלח", failed: "נכשל", done: "הושלם" };

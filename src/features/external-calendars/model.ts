// GAP-07 (owner (825) א): what the screen shows of a person's external calendar. Pure.

/** The failure codes of a pull (= app.external_calendar_codes()), in plain Hebrew. */
export const PULL_CODE_TEXT: Record<string, string> = {
  url_invalid: "הקישור אינו כתובת https ציבורית",
  dns_failed: "לא מצאנו את השרת של היומן",
  address_refused: "השרת של היומן נמצא ברשת פנימית",
  connect_failed: "לא הצלחנו להתחבר לשרת של היומן",
  tls_failed: "החיבור המאובטח לשרת נכשל",
  timeout: "השרת של היומן לא ענה בזמן",
  redirect: "השרת הפנה לכתובת אחרת (לא עוברים להפניות)",
  http_status: "השרת של היומן סירב לבקשה (ייתכן שהקישור הוחלף או בוטל)",
  too_large: "היומן גדול מדי (עד 2MB)",
  not_calendar: "הקישור לא מחזיר יומן בפורמט ICS",
  secret_unreadable: "לא הצלחנו לפענח את הקישור השמור. מחקו את היומן והוסיפו אותו שוב",
  invalid_events: "האירועים ביומן אינם תקינים",
  other: "שגיאה לא צפויה",
};

export function pullCodeText(code: string | null): string | null {
  if (!code) return null;
  return PULL_CODE_TEXT[code] ?? PULL_CODE_TEXT.other;
}

export const EXTERNAL_CALENDAR_MAX = 3;

export type ExternalCalendarView = {
  id: string;
  label: string;
  host: string;
  active: boolean;
  eventCount: number;
  truncated: boolean;
  lastOkAt: string | null;
  lastPulledAt: string | null;
  errorCode: string | null;
  failCount: number;
};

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

/** Owner (874) ב: days without a good read after which a calendar's busy time stops counting (= app.external_calendar_stale_days()). */
export const EXTERNAL_CALENDAR_STALE_DAYS = 7;

/**
 * The moment a calendar's busy time stopped counting for want of a good read: null while it counts (or is switched off).
 * A never-read calendar counts from the day it was added.
 */
export function staleSince(calendar: { active: boolean; lastOkAt: string | null; createdAt: string }, now: Date): string | null {
  if (!calendar.active) return null;
  const since = calendar.lastOkAt ?? calendar.createdAt;
  const ms = Date.parse(since);
  if (!Number.isFinite(ms)) return null;
  return now.getTime() - ms > EXTERNAL_CALENDAR_STALE_DAYS * 86_400_000 ? since : null;
}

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
  createdAt: string;
  // (876) ב: events of the last good read skipped because their time zone could not be worked out
  unreadEvents: number;
};

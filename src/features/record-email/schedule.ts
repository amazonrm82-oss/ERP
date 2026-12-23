// EML-06: a card email sent at a chosen time. The database judges the time again (app.record_email_send_at_ok): after now,
// on a 5-minute mark, no later than the 30th day after today in the business's zone. These are the send window's own rules
// and texts.

import { zoneDate, zonedIso } from "@/lib/format";

export const SCHEDULE_DAYS_AHEAD = 30;
export const SCHEDULE_STEP_MINUTES = 5;

/** Every time of day on a 5-minute mark, "HH:MM". */
export function scheduleTimes(): string[] {
  const out: string[] = [];
  for (let minutes = 0; minutes < 24 * 60; minutes += SCHEDULE_STEP_MINUTES) {
    out.push(`${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`);
  }
  return out;
}

/** A calendar day "YYYY-MM-DD" plus whole days. */
export function addDays(day: string, days: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** The first 5-minute mark after now in the zone ("HH:MM"; null when none is left today). */
export function nextScheduleTime(now: Date, timeZone: string): string | null {
  const today = zoneDate(now, timeZone);
  return scheduleTimes().find((time) => new Date(zonedIso(today, time, timeZone)).getTime() > now.getTime() + 60_000) ?? null;
}

/** The chosen day and time in the business's zone as a UTC instant (ISO), or null when either is malformed. */
export function scheduleSendIso(day: string, time: string, timeZone: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
  const iso = zonedIso(day, time, timeZone);
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}

/** Why the time cannot be chosen (null = it can): = app.record_email_send_at_ok. */
export function scheduleSendProblem(iso: string | null, now: Date, timeZone: string): string | null {
  if (!iso) return "בחרו יום ושעה לשליחה.";
  const at = new Date(iso);
  if (at.getTime() <= now.getTime()) return "בחרו מועד מאוחר יותר מעכשיו.";
  if (at.getUTCSeconds() !== 0 || at.getUTCMilliseconds() !== 0 || at.getUTCMinutes() % SCHEDULE_STEP_MINUTES !== 0) {
    return "אפשר לתזמן בקפיצות של 5 דקות.";
  }
  if (zoneDate(at, timeZone) > addDays(zoneDate(now, timeZone), SCHEDULE_DAYS_AHEAD)) return `אפשר לתזמן עד ${SCHEDULE_DAYS_AHEAD} יום קדימה.`;
  return null;
}

/**
 * The card's line for a scheduled email, in the business's zone. Never throws (RVW-225): an unknown zone falls back to
 * Asia/Jerusalem, and a time that cannot be written at all reads "מתוזמן", so a formatting problem never fails a send that
 * already succeeded.
 */
export function scheduledAtText(iso: string, timeZone: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "מתוזמן";
  for (const zone of [timeZone, "Asia/Jerusalem"]) {
    try {
      return `מתוזמן ל-${new Intl.DateTimeFormat("he-IL", { dateStyle: "short", timeStyle: "short", timeZone: zone }).format(at)}`;
    } catch {
      // an unknown zone: try the next one
    }
  }
  return "מתוזמן";
}

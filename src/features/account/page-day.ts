// Owner answer (1043) ב: the first page load of a day in a business frame marks the person as seen that day
// (public.record_page_day). The browser keeps a day marker per person, so a device asks the database at most once a day.

/** The browser storage key of the day marker; per person, so another person signing in on the device is counted too. */
export function pageDayKey(userId: string): string {
  return `mx-page-day:${userId}`;
}

/** Today's business-day key, YYYY-MM-DD in Asia/Jerusalem (the day app.sign_in_days counts). */
export function jerusalemDay(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** True when this device has not recorded the person's day yet. */
export function pageDayDue(stored: string | null, today: string): boolean {
  return stored !== today;
}

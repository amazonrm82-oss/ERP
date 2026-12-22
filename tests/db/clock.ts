/**
 * RVW-191 ז: a test that writes dates relative to "today" in the business's zone and then reads what the database
 * works out from its own clock must not straddle midnight in that zone: the dates the test wrote belong to one day and
 * the database's "today" to the next (seen in test 274 when the run crossed midnight in Israel). The database clock
 * cannot be frozen from a test, so such a test waits out the last moments of the day before it starts.
 */

/** Milliseconds from `at` to the next midnight in `timeZone` (Israel moves its clocks at 02:00, never at midnight). */
export function msToMidnight(timeZone = "Asia/Jerusalem", at: Date = new Date()): number {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const elapsed = ((part("hour") * 60 + part("minute")) * 60 + part("second")) * 1000 + at.getMilliseconds();
  return 24 * 60 * 60 * 1000 - elapsed;
}

/** The longest a test that calls `awayFromMidnight` may take without crossing midnight. */
export const MIDNIGHT_MARGIN_MS = 30_000;

/** Waits until the next midnight in `timeZone` has passed when it is less than `marginMs` away; else returns at once. */
export async function awayFromMidnight(timeZone = "Asia/Jerusalem", marginMs = MIDNIGHT_MARGIN_MS): Promise<void> {
  const left = msToMidnight(timeZone);
  if (left < marginMs) await new Promise((resolve) => setTimeout(resolve, left + 1_000));
}

/** A hook timeout that covers the longest wait of `awayFromMidnight`. */
export const MIDNIGHT_WAIT_TIMEOUT_MS = MIDNIGHT_MARGIN_MS + 15_000;

/**
 * RVW-191 ז: a test that counts requests in a bucket of one clock minute (`date_trunc('minute', now())`, e.g. the public
 * API's per-key minute) and expects the last of a burst to be refused must not straddle the minute's end: the requests
 * after it land in a new, empty bucket. Waits out the last `marginMs` of the current minute; else returns at once.
 */
export async function awayFromMinuteEnd(marginMs = 10_000, at: number = Date.now()): Promise<void> {
  const left = 60_000 - (at % 60_000);
  if (left < marginMs) await new Promise((resolve) => setTimeout(resolve, left + 500));
}

/** The longest wait of `awayFromMinuteEnd` with its default margin. */
export const MINUTE_WAIT_MS = 10_500;

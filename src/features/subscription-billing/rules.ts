// BIL-02..BIL-06: the pure rules of Mexuz's billing, mirrored by app.billing_price, app.billing_period_end,
// app.billing_prorate and app.billing_vat (migration _billing_tables.sql). Both are checked against the shared fixture
// tests/unit/fixtures/billing-rules.json (tests/unit/subscription-billing-rules.test.ts and tests/db/396). Change both.

export type BillingCycle = "monthly" | "annual";
export type PriceUnit = "org" | "seat";

/** A full period, before VAT (agorot): monthly = the monthly price; annual = 12 x the annual price; a seat plan x seats. */
export function billingPrice(monthly: number, annual: number, unit: string, cycle: string, seats: number): number | null {
  if (![monthly, annual, seats].every(Number.isSafeInteger) || seats < 1 || monthly < 0 || annual < 0) return null;
  if (unit !== "org" && unit !== "seat") return null;
  if (cycle !== "monthly" && cycle !== "annual") return null;
  return (cycle === "monthly" ? monthly : annual * 12) * (unit === "seat" ? seats : 1);
}

const parseDay = (day: string): { y: number; m: number; d: number } | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  return match ? { y: Number(match[1]), m: Number(match[2]), d: Number(match[3]) } : null;
};
const pad = (n: number, width = 2) => String(n).padStart(width, "0");
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** 1 or 12 months after the start, on the billing day clamped to the month's last day ("YYYY-MM-DD"). */
export function billingPeriodEnd(start: string, cycle: string, anchorDay: number): string | null {
  const day = parseDay(start);
  if (!day || (cycle !== "monthly" && cycle !== "annual") || !Number.isInteger(anchorDay) || anchorDay < 1 || anchorDay > 31) return null;
  const total = day.y * 12 + (day.m - 1) + (cycle === "annual" ? 12 : 1);
  const y = Math.floor(total / 12);
  const m = (total % 12) + 1;
  return `${pad(y, 4)}-${pad(m)}-${pad(Math.min(anchorDay, daysInMonth(y, m)))}`;
}

/** Whole days between two "YYYY-MM-DD" days (b - a). */
export function daysBetween(a: string, b: string): number {
  const x = parseDay(a);
  const y = parseDay(b);
  if (!x || !y) return NaN;
  return Math.round((Date.UTC(y.y, y.m - 1, y.d) - Date.UTC(x.y, x.m - 1, x.d)) / 86_400_000);
}

/** Lead's choice: the full period's amount x days left / days in the period, rounded half up (agorot). */
export function prorate(full: number, totalDays: number, daysLeft: number): number | null {
  if (![full, totalDays, daysLeft].every(Number.isSafeInteger) || totalDays < 1 || full < 0) return null;
  const left = Math.max(Math.min(daysLeft, totalDays), 0);
  return Math.floor((full * left * 2 + totalDays) / (2 * totalDays));
}

/** VAT on a net amount, rounded half up once per charge. */
export function vatOf(net: number, rateBp: number): number | null {
  if (!Number.isSafeInteger(net) || !Number.isSafeInteger(rateBp) || net < 0 || rateBp < 0) return null;
  return Math.floor((net * rateBp * 2 + 10_000) / 20_000);
}

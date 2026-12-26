// EXP-01..03: pure helpers of the expenses screens (no database, unit-tested).

/** A month "YYYY-MM" between 2000 and 2099, else null. */
export function parseMonth(value: unknown): string | null {
  return typeof value === "string" && /^20\d{2}-(0[1-9]|1[0-2])$/.test(value) ? value : null;
}

/** The first day of the month and the first day of the next one ("2026-12" -> 2026-12-01, 2027-01-01). */
export function monthBounds(month: string): { from: string; to: string } {
  const [year, m] = month.split("-").map(Number);
  const next = m === 12 ? `${year + 1}-01` : `${year}-${String(m + 1).padStart(2, "0")}`;
  return { from: `${month}-01`, to: `${next}-01` };
}

/** The month `delta` months away ("2026-01", -1 -> "2025-12"). */
export function shiftMonth(month: string, delta: number): string {
  const [year, m] = month.split("-").map(Number);
  const index = year * 12 + (m - 1) + delta;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

const MONTHS = ["ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני", "יולי", "אוגוסט", "ספטמבר", "אוקטובר", "נובמבר", "דצמבר"];

/** "דצמבר 2026". */
export function monthTitle(month: string): string {
  const [year, m] = month.split("-").map(Number);
  return `${MONTHS[m - 1]} ${year}`;
}

/** The VAT part of an amount that includes VAT at `rateBp` (1800 = 18%), half up in agorot (as app.amount_before_vat). */
export function vatPartOf(amountAgorot: number, rateBp: number): number {
  if (rateBp <= 0) return 0;
  return amountAgorot - Math.round((amountAgorot * 10000) / (10000 + rateBp));
}

/**
 * EXP-02: an expense as a cost: before VAT in a business that charges VAT (or whose status is not set, as the profit
 * report), else as paid. Mirrors app.deal_profit_rows' line.
 */
export function expenseNet(amountAgorot: number, vatAgorot: number, charges: boolean | null): number {
  return charges === false ? amountAgorot : amountAgorot - vatAgorot;
}

// PL-05: a bulk price update by percent. The rule of one row's new price = app.price_bulk_new (migration bulk_price_update);
// both run tests/unit/fixtures/bulk-prices.json.

export const BULK_ROUNDINGS = ["agora", "shekel"] as const;
export type BulkRounding = (typeof BULK_ROUNDINGS)[number];
export const BULK_ROUNDING_LABELS: Record<BulkRounding, string> = { agora: "לאגורה", shekel: "לשקל שלם" };

export const BULK_TARGETS = ["category", "price_list"] as const;
export type BulkTarget = (typeof BULK_TARGETS)[number];

// app.price_bulk_check
export const BULK_PERCENT_MIN_BP = -5000;
export const BULK_PERCENT_MAX_BP = 10000;
export const BULK_MAX_ROWS = 2000;
export const BULK_PRICE_MAX_AGOROT = 1_000_000_000_000;

const TWO = BigInt(2);
const BASIS = BigInt(10000);
const HUNDRED = BigInt(100);

/**
 * old x (10000 + bp) / 10000, half up to the agora; 'shekel': then half up to the whole shekel, but only when that keeps
 * the change's direction and does not turn a price above 0 into 0 (else the agora result). null on bad input.
 */
export function bulkPrice(oldAgorot: number, percentBp: number, rounding: BulkRounding): number | null {
  if (!Number.isSafeInteger(oldAgorot) || oldAgorot < 0 || !Number.isInteger(percentBp)) return null;
  if (!(BULK_ROUNDINGS as readonly string[]).includes(rounding)) return null;
  const agora = (BigInt(oldAgorot) * (BASIS + BigInt(percentBp)) * TWO + BASIS) / (BASIS * TWO);
  if (rounding === "agora") return Number(agora);
  const shekel = ((agora * TWO + HUNDRED) / (HUNDRED * TWO)) * HUNDRED;
  const old = BigInt(oldAgorot);
  if ((percentBp > 0 && shekel < old) || (percentBp < 0 && shekel > old) || (shekel === BigInt(0) && old > BigInt(0))) return Number(agora);
  return Number(shekel);
}

/** "5" or "-2.5" percent -> basis points; null when out of range or not a number. */
export function parseBulkPercent(text: string): number | null {
  const match = /^([+-]?)(\d{1,3})(?:\.(\d{1,2}))?$/.exec(text.replace(/%/g, "").trim());
  if (!match) return null;
  const bp = (Number(match[2]) * 100 + Number((match[3] ?? "").padEnd(2, "0"))) * (match[1] === "-" ? -1 : 1);
  if (bp === 0 || bp < BULK_PERCENT_MIN_BP || bp > BULK_PERCENT_MAX_BP) return null;
  return bp;
}

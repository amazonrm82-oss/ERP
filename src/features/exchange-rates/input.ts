/** DEAL-12: a rate as the platform owner types it: up to 6 decimals, above 0 and below 10,000 shekels per unit. */
export function parseRate(input: string): number | null {
  const cleaned = input.trim().replace(",", ".");
  if (!/^\d{1,4}(\.\d{1,6})?$/.test(cleaned)) return null;
  const rate = Number(cleaned);
  return rate > 0 && rate < 10_000 ? rate : null;
}

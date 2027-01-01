import { formatDate } from "@/lib/format";

import { formatForeignAmount, formatRate, isDealForeignCurrency, type DealForeignCurrency } from "./currencies";

export type DealForeignView = {
  currency: DealForeignCurrency;
  // "$1,250.50"
  amountText: string;
  // the edit form's input: "1250.50"
  amountInput: string;
  // "לפי שער 3.65 מ-31 בדצמ׳ 2026"
  rateText: string;
};

/** DEAL-12: the deal's foreign amount for the card, or null for a shekel deal (or a row this code does not understand). */
export function dealForeignView(
  currency: string | null | undefined,
  cents: number | string | null | undefined,
  rate: number | string | null | undefined,
  rateOn: string | null | undefined,
): DealForeignView | null {
  if (!isDealForeignCurrency(currency) || cents === null || cents === undefined) return null;
  const value = Number(cents);
  if (!Number.isSafeInteger(value) || value < 0) return null;
  const rateValue = rate === null || rate === undefined ? null : Number(rate);
  return {
    currency,
    amountText: formatForeignAmount(value, currency),
    amountInput: (value / 100).toFixed(value % 100 === 0 ? 0 : 2),
    rateText: rateValue && rateOn ? `לפי שער ${formatRate(rateValue)} מ-${formatDate(rateOn)}` : "",
  };
}

/** The card's value line: the foreign amount first, then its shekel value and the rate. */
export function foreignAmountLine(view: DealForeignView, shekelText: string): string {
  return view.rateText ? `${view.amountText} (${shekelText}, ${view.rateText})` : `${view.amountText} (${shekelText})`;
}

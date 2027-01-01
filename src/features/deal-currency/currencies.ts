import { LOCALE } from "@/lib/app";

/**
 * DEAL-12 (owner's answer (1146) א): the foreign currencies a deal's amount may be given in. Mirrors
 * app.deal_foreign_currencies() and the checks of migration deal_currency (tests/unit/deal-currency.test.ts reads it).
 * Shekels are not in the list: a shekel deal keeps foreign_currency null. Accounting documents, quotes, orders and deal
 * lines stay in shekels; deals.amount_agorot is always the shekel value every report adds.
 */
export const DEAL_FOREIGN_CURRENCIES = ["USD", "EUR", "GBP"] as const;
export type DealForeignCurrency = (typeof DEAL_FOREIGN_CURRENCIES)[number];

/** The choice of the deal form: "ILS" = shekels (no foreign amount). */
export const DEAL_CURRENCY_CHOICES = ["ILS", ...DEAL_FOREIGN_CURRENCIES] as const;
export type DealCurrencyChoice = (typeof DEAL_CURRENCY_CHOICES)[number];

export const DEAL_CURRENCY_LABELS: Record<DealCurrencyChoice, string> = {
  ILS: "שקל (₪)",
  USD: "דולר ($)",
  EUR: "אירו (€)",
  GBP: "לירה שטרלינג (£)",
};

export const DEAL_CURRENCY_SYMBOLS: Record<DealCurrencyChoice, string> = { ILS: "₪", USD: "$", EUR: "€", GBP: "£" };

export function isDealForeignCurrency(value: unknown): value is DealForeignCurrency {
  return typeof value === "string" && (DEAL_FOREIGN_CURRENCIES as readonly string[]).includes(value);
}

export function isDealCurrencyChoice(value: unknown): value is DealCurrencyChoice {
  return typeof value === "string" && (DEAL_CURRENCY_CHOICES as readonly string[]).includes(value);
}

/**
 * The shekel value (agorot) of an amount in a foreign currency (cents) at a rate in shekels per one unit, rounded half up,
 * as the trigger deals_zz_foreign_amount works it out (round(cents x rate)). The rate has at most 6 decimals, so the
 * product is computed on integers: rate x 10^6.
 */
export function foreignToAgorot(cents: number, rate: number): number {
  const micro = BigInt(Math.round(rate * 1_000_000));
  const product = BigInt(cents) * micro;
  return Number((product + BigInt(500_000)) / BigInt(1_000_000));
}

const formats = new Map<string, Intl.NumberFormat>();

/** "‎$1,250.50" from cents, in the currency given. Whole units are shown without the ".00". */
export function formatForeignAmount(cents: number, currency: DealForeignCurrency): string {
  const whole = cents % 100 === 0;
  const key = `${currency}:${whole}`;
  let format = formats.get(key);
  if (!format) {
    format = new Intl.NumberFormat(LOCALE, { style: "currency", currency, ...(whole ? { maximumFractionDigits: 0 } : {}) });
    formats.set(key, format);
  }
  return format.format(cents / 100);
}

/** The rate as typed and shown: up to 4 decimals ("3.6512"). */
export function formatRate(rate: number): string {
  return new Intl.NumberFormat(LOCALE, { minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(rate);
}

/** The cents of a deal form's amount ("1,250.50" -> 125050), the same rule as the shekel field; null = not an amount. */
export function parseForeignAmount(input: string): number | null {
  const cleaned = input.replace(/[$€£,\s]/g, "");
  if (cleaned === "" || !/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const [whole, fraction = ""] = cleaned.split(".");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(cents) ? cents : null;
}

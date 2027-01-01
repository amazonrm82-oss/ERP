import type { DealForeignCurrency } from "@/features/deal-currency/currencies";

/** DEAL-12: one representative rate the provider answered, in shekels per one unit of the currency. */
export type RateQuote = { currency: DealForeignCurrency; rateOn: string; rate: number };

/**
 * DEAL-12: where the daily Bank of Israel rates come from. Only the fake exists (no real network call, no secret); a real
 * adapter is one file plus one line in select.ts. The answer is written by the platform owner's own session through
 * public.platform_set_exchange_rate; nothing calls a provider on a schedule (no route, cron or service key).
 */
export type ExchangeRateProvider = {
  code: string;
  /** The rates of the last published day on or before `day` (YYYY-MM-DD); an empty list = nothing published. */
  fetchRates(day: string): Promise<RateQuote[]>;
};

import type { ExchangeRateProvider, RateQuote } from "./types";

/** Fixed rates, so a local run and the tests see the same numbers. Never a real rate. */
export const FAKE_RATES = { USD: 3.65, EUR: 3.95, GBP: 4.6 } as const;

/** The last weekday on or before the day (the Bank of Israel publishes Monday to Friday). */
function lastWeekday(day: string): string {
  const date = new Date(`${day}T12:00:00Z`);
  while (date.getUTCDay() === 0 || date.getUTCDay() === 6) date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

export function createFakeExchangeRateProvider(): ExchangeRateProvider {
  return {
    code: "fake",
    async fetchRates(day: string): Promise<RateQuote[]> {
      const rateOn = lastWeekday(day);
      return (Object.keys(FAKE_RATES) as Array<keyof typeof FAKE_RATES>).map((currency) => ({ currency, rateOn, rate: FAKE_RATES[currency] }));
    },
  };
}

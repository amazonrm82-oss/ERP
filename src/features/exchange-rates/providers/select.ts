import { createFakeExchangeRateProvider } from "./fake";
import type { ExchangeRateProvider } from "./types";

type Env = Record<string, string | undefined>;

const ADAPTERS: Record<string, () => ExchangeRateProvider> = {
  fake: createFakeExchangeRateProvider,
};

/** Adapters that may run only off Vercel or on a Vercel development environment. */
const LOCAL_ONLY = new Set(["fake"]);

/**
 * DEAL-12: the provider named by EXCHANGE_RATES_PROVIDER. An unknown code is none; the fake is refused on a Vercel
 * production or preview deployment, so fake rates never reach a live business. None = the admin page offers only typing a
 * rate by hand.
 */
export function exchangeRateProvider(env: Env = process.env): ExchangeRateProvider | null {
  const name = (env.EXCHANGE_RATES_PROVIDER ?? "").trim().toLowerCase();
  if (name === "" || !Object.hasOwn(ADAPTERS, name)) return null;
  const vercel = env.VERCEL_ENV?.trim() ?? "";
  if (LOCAL_ONLY.has(name) && !(vercel === "" || vercel === "development")) return null;
  return ADAPTERS[name]();
}

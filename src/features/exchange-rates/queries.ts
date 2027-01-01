import "server-only";

import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { isDealForeignCurrency, type DealForeignCurrency } from "@/features/deal-currency/currencies";

export type ExchangeRate = { currency: DealForeignCurrency; rateOn: string; rate: number; source: "boi" | "manual" };

/** DEAL-12: the newest rates (every signed-in user reads public.exchange_rates), newest day first. */
export async function listExchangeRates(limit = 60): Promise<ExchangeRate[]> {
  const supabase = await createClient();
  const rows = must(
    await supabase.from("exchange_rates").select("currency, rate_on, rate, source").order("rate_on", { ascending: false }).order("currency").limit(limit),
    "exchange rates",
  );
  return rows.flatMap((row) =>
    isDealForeignCurrency(row.currency) ? [{ currency: row.currency, rateOn: row.rate_on, rate: Number(row.rate), source: row.source === "boi" ? ("boi" as const) : ("manual" as const) }] : [],
  );
}

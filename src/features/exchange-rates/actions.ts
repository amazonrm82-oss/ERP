"use server";

import { revalidatePath } from "next/cache";

import { isDealForeignCurrency } from "@/features/deal-currency/currencies";
import { fail, formValues, type FormState } from "@/lib/action-result";
import { sessionCheck } from "@/lib/auth";
import { isCalendarDate } from "@/lib/calendar-date";
import { SESSION_EXPIRED } from "@/lib/errors";
import { zoneDate } from "@/lib/format";
import { paths } from "@/lib/paths";
import { createClient } from "@/lib/supabase/server";

import { parseRate } from "./input";
import { exchangeRateProvider } from "./providers/select";

function rateError(error: { code?: string }): string {
  if (error.code === "42501") return "רק בעלי הפלטפורמה מעדכנים שערים, אחרי אימות דו-שלבי. התחברו מחדש ונסו שוב.";
  if (error.code === "22023") return "השער אינו תקין. בדקו את המטבע, את התאריך (לא עתידי) ואת השער.";
  return "הפעולה נכשלה. נסו שוב.";
}

async function client() {
  if (!(await sessionCheck()).ok) return null;
  return createClient();
}

const text = (formData: FormData, name: string) => {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim() : "";
};

/** DEAL-12: the platform owner types a currency's rate of a day (public.platform_set_exchange_rate judges the rights again). */
export async function setExchangeRateAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const supabase = await client();
  if (!supabase) return fail(SESSION_EXPIRED);
  const currency = text(formData, "currency");
  const day = text(formData, "rate_on");
  const rate = parseRate(text(formData, "rate"));
  if (!isDealForeignCurrency(currency)) return fail("יש לבחור מטבע.", { values: formValues(formData), fieldErrors: { currency: "יש לבחור מטבע." } });
  if (!isCalendarDate(day) || day > zoneDate(new Date())) {
    return fail("יש לבחור תאריך שכבר הגיע.", { values: formValues(formData), fieldErrors: { rate_on: "יש לבחור תאריך שכבר הגיע." } });
  }
  if (rate === null) {
    return fail("השער אינו תקין.", { values: formValues(formData), fieldErrors: { rate: "שער בשקלים ליחידה אחת, למשל 3.6512." } });
  }
  const { error } = await supabase.rpc("platform_set_exchange_rate", { p_currency: currency, p_rate_on: day, p_rate: rate, p_source: "manual" });
  if (error) return fail(rateError(error), { values: formValues(formData) });
  revalidatePath(paths.adminExchangeRates);
  return { ok: true, message: "השער נשמר." };
}

/**
 * DEAL-12: takes today's rates from the provider (only the fake exists; none on a live deployment) and writes them with the
 * platform owner's own session. No service key: the database judges the owner and logs each rate.
 */
export async function fetchExchangeRatesAction(): Promise<FormState> {
  const supabase = await client();
  if (!supabase) return fail(SESSION_EXPIRED);
  const provider = exchangeRateProvider();
  if (!provider) return fail("אין ספק שערים מוגדר. אפשר להזין שער ידנית.");
  let quotes;
  try {
    quotes = await provider.fetchRates(zoneDate(new Date()));
  } catch {
    return fail("לא הצלחנו לקבל שערים מהספק. נסו שוב מאוחר יותר, או הזינו שער ידנית.");
  }
  for (const quote of quotes) {
    const { error } = await supabase.rpc("platform_set_exchange_rate", {
      p_currency: quote.currency,
      p_rate_on: quote.rateOn,
      p_rate: quote.rate,
      // the fake's fixed rates are never marked as the Bank of Israel's
      p_source: provider.code === "fake" ? "manual" : "boi",
    });
    if (error) return fail(rateError(error));
  }
  revalidatePath(paths.adminExchangeRates);
  return { ok: true, message: quotes.length === 0 ? "הספק לא החזיר שערים." : `נשמרו ${quotes.length} שערים.` };
}

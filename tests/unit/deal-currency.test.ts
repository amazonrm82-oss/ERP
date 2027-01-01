import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  DEAL_CURRENCY_CHOICES,
  DEAL_FOREIGN_CURRENCIES,
  foreignToAgorot,
  formatForeignAmount,
  parseForeignAmount,
} from "@/features/deal-currency/currencies";
import { dealCurrencyFromForm, FOREIGN_AMOUNT_REQUIRED } from "@/features/deal-currency/form";
import { dealForeignView } from "@/features/deal-currency/view";
import { parseRate } from "@/features/exchange-rates/input";
import { createFakeExchangeRateProvider, FAKE_RATES } from "@/features/exchange-rates/providers/fake";
import { exchangeRateProvider } from "@/features/exchange-rates/providers/select";
import { STEP_ERRORS } from "@/features/automations/describe";
import { dbErrorMessage } from "@/lib/errors";

const dir = path.resolve(__dirname, "../../supabase/migrations");
const migration = readFileSync(path.join(dir, readdirSync(dir).find((f) => f.endsWith("_deal_currency.sql"))!), "utf8");

function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

describe("deal currency (DEAL-12)", () => {
  it("the closed list equals app.deal_foreign_currencies() and the checks of the migration", () => {
    const list = `'${DEAL_FOREIGN_CURRENCIES.join("', '")}'`;
    expect(migration).toContain(`select array[${list}]::text[]`);
    expect(migration).toContain(`check (currency = any (array[${list}]))`);
    expect(migration).toContain(`foreign_currency in (${list})`);
    expect(DEAL_CURRENCY_CHOICES[0]).toBe("ILS");
  });

  it("works out the shekel value as the trigger does: round(cents x rate), half up", () => {
    expect(foreignToAgorot(100050, 3.6)).toBe(360180);
    expect(foreignToAgorot(1, 3.65)).toBe(4); // 3.65 -> 4
    expect(foreignToAgorot(1, 3.649999)).toBe(4); // 3.649999 -> 4
    expect(foreignToAgorot(1, 3.4)).toBe(3);
    expect(foreignToAgorot(1, 0.5)).toBe(1);
    expect(foreignToAgorot(3, 1.166667)).toBe(4); // 3.500001 -> 4
    expect(foreignToAgorot(10_000_000_000_000, 3.612345)).toBe(36_123_450_000_000);
    expect(migration).toContain("round(new.foreign_amount::numeric * v_rate)");
  });

  it("reads an amount typed in the currency", () => {
    expect(parseForeignAmount("1,250.5")).toBe(125050);
    expect(parseForeignAmount("$ 99")).toBe(9900);
    expect(parseForeignAmount("€12.345")).toBeNull();
    expect(parseForeignAmount("")).toBeNull();
    expect(parseForeignAmount("-3")).toBeNull();
    expect(formatForeignAmount(125050, "USD")).toContain("1,250.50");
    expect(formatForeignAmount(125000, "EUR")).not.toContain(".00");
  });

  it("the form changes the currency only when it showed the field", () => {
    expect(dealCurrencyFromForm(form({ amount: "100" }))).toEqual({ kind: "none" });
    expect(dealCurrencyFromForm(form({ currency_offered: "1", foreign_currency: "ILS", amount: "100" }))).toEqual({
      kind: "ils",
      patch: { foreign_currency: null, foreign_amount: null },
    });
    expect(dealCurrencyFromForm(form({ currency_offered: "1", foreign_currency: "USD", amount: "1,000" }))).toEqual({
      kind: "foreign",
      patch: { foreign_currency: "USD", foreign_amount: 100000 },
    });
    expect(dealCurrencyFromForm(form({ currency_offered: "1", foreign_currency: "USD", amount: "" }))).toEqual({
      kind: "error",
      field: "amount",
      message: FOREIGN_AMOUNT_REQUIRED,
    });
    expect(dealCurrencyFromForm(form({ currency_offered: "1", foreign_currency: "JPY", amount: "1" }))).toMatchObject({ kind: "error", field: "foreign_currency" });
  });

  it("the card shows the foreign amount only for a known currency", () => {
    expect(dealForeignView("USD", 125050, 3.6, "2026-12-30")).toMatchObject({ currency: "USD", amountInput: "1250.50" });
    expect(dealForeignView("USD", 125000, "3.600000", "2026-12-30")?.rateText).toContain("3.60");
    expect(dealForeignView(null, null, null, null)).toBeNull();
    expect(dealForeignView("JPY", 1, 1, "2026-12-30")).toBeNull();
  });

  it("a rate as the platform owner types it", () => {
    expect(parseRate("3.6512")).toBe(3.6512);
    expect(parseRate("3,65")).toBe(3.65);
    expect(parseRate("0")).toBeNull();
    expect(parseRate("10000")).toBeNull();
    expect(parseRate("3.1234567")).toBeNull();
    expect(parseRate("abc")).toBeNull();
  });

  it("the fake provider answers fixed rates of the last weekday, and never on a live deployment", async () => {
    const quotes = await createFakeExchangeRateProvider().fetchRates("2027-01-02"); // a Saturday
    expect(quotes).toEqual(DEAL_FOREIGN_CURRENCIES.map((currency) => ({ currency, rateOn: "2027-01-01", rate: FAKE_RATES[currency] })));
    expect(exchangeRateProvider({})).toBeNull();
    expect(exchangeRateProvider({ EXCHANGE_RATES_PROVIDER: "fake" })?.code).toBe("fake");
    expect(exchangeRateProvider({ EXCHANGE_RATES_PROVIDER: "fake", VERCEL_ENV: "development" })?.code).toBe("fake");
    expect(exchangeRateProvider({ EXCHANGE_RATES_PROVIDER: "fake", VERCEL_ENV: "production" })).toBeNull();
    expect(exchangeRateProvider({ EXCHANGE_RATES_PROVIDER: "fake", VERCEL_ENV: "preview" })).toBeNull();
    expect(exchangeRateProvider({ EXCHANGE_RATES_PROVIDER: "boi" })).toBeNull();
  });

  it("every hint the migration raises has a Hebrew message", () => {
    const hints = [...migration.matchAll(/hint = '([a-z_]+:[a-z_]+)'/g)].map((m) => m[1]);
    expect(new Set(hints)).toEqual(new Set(["deal_currency:pair", "deal_currency:recurring", "feature:deal_currency", "deal_currency:lines", "deal_currency:no_rate", "deal_currency:too_big", "deal_currency:quote"]));
    for (const hint of hints) {
      const message = dbErrorMessage({ code: "P0001", hint, message: "x" });
      expect(message, hint).toMatch(/[א-ת]/);
      expect(message, hint).not.toBe(dbErrorMessage({ code: "P0001", hint: "unknown:hint", message: "x" }));
    }
  });

  it("an automation's create_quote step on a foreign deal fails with a Hebrew line", () => {
    const message = /raise exception '(a deal with a foreign amount takes no quote)'/.exec(migration)?.[1];
    expect(message).toBeDefined();
    expect(STEP_ERRORS[message as string]).toContain("לשקלים");
  });
});

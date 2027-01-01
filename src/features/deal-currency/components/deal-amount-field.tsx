"use client";

import { useState } from "react";

import { SelectField, TextField } from "@/components/ui/field";

import { DEAL_CURRENCY_CHOICES, DEAL_CURRENCY_LABELS, DEAL_CURRENCY_SYMBOLS, isDealCurrencyChoice, type DealCurrencyChoice } from "../currencies";

type Props = {
  // DEAL-12: the currency choice shows while the plan holds deal_currency, or the deal already has a foreign amount
  offer: boolean;
  currency: string | null | undefined;
  amount: string | undefined;
  error?: string;
  currencyError?: string;
  // the shekel field's own hint (DLI-03: empty = worked out from the lines or the first year)
  hint?: string;
  placeholder?: string;
};

/** The deal form's value: an amount, and when offered its currency. A foreign amount is kept in shekels too, at the rate. */
export function DealAmountField({ offer, currency, amount, error, currencyError, hint, placeholder }: Props) {
  const [choice, setChoice] = useState<DealCurrencyChoice>(isDealCurrencyChoice(currency) ? currency : "ILS");
  // the typed number is kept when the currency changes (controlled, so a re-render of the field never drops it)
  const [typed, setTyped] = useState(amount ?? "");
  const foreign = choice !== "ILS";
  const field = (
    <TextField
      label={`שווי (${DEAL_CURRENCY_SYMBOLS[choice]})`}
      name="amount"
      dir="ltr"
      inputMode="decimal"
      autoComplete="off"
      placeholder={placeholder}
      value={typed}
      onChange={(event) => setTyped(event.target.value)}
      error={error}
      hint={
        foreign
          ? "נשמר גם בשקלים, לפי השער היציג האחרון של בנק ישראל ביום השמירה (בעסקה שנסגרה בהצלחה: ביום הסגירה). שורות מוצר והצעות מחיר הן בשקלים."
          : hint
      }
    />
  );
  if (!offer) return field;
  return (
    <div className="space-y-4">
      <input type="hidden" name="currency_offered" value="1" />
      <SelectField label="מטבע" name="foreign_currency" value={choice} onChange={(event) => setChoice(isDealCurrencyChoice(event.target.value) ? event.target.value : "ILS")} error={currencyError}>
        {DEAL_CURRENCY_CHOICES.map((code) => (
          <option key={code} value={code}>
            {DEAL_CURRENCY_LABELS[code]}
          </option>
        ))}
      </SelectField>
      {field}
    </div>
  );
}

import { isDealCurrencyChoice, parseForeignAmount, type DealForeignCurrency } from "./currencies";

export type DealCurrencyForm =
  // the form has no currency field: the deal's currency is left as it is
  | { kind: "none" }
  // shekels: the amount goes to amount_agorot and any foreign amount is cleared
  | { kind: "ils"; patch: { foreign_currency: null; foreign_amount: null } }
  // a foreign amount: amount_agorot is not sent, the database works it out at the rate
  | { kind: "foreign"; patch: { foreign_currency: DealForeignCurrency; foreign_amount: number } }
  | { kind: "error"; field: "amount" | "foreign_currency"; message: string };

export const FOREIGN_AMOUNT_REQUIRED = "יש להזין סכום במטבע שנבחר, למשל 1,250.";

/**
 * DEAL-12: reads the deal form's currency choice. Only a form that showed the field (hidden `currency_offered`) changes
 * the currency; an unknown code is refused; a foreign currency needs an amount (the database keeps both or neither).
 */
export function dealCurrencyFromForm(formData: FormData): DealCurrencyForm {
  if (!formData.has("currency_offered")) return { kind: "none" };
  const choice = formData.get("foreign_currency");
  if (!isDealCurrencyChoice(choice)) return { kind: "error", field: "foreign_currency", message: "יש לבחור מטבע." };
  if (choice === "ILS") return { kind: "ils", patch: { foreign_currency: null, foreign_amount: null } };
  const text = formData.get("amount");
  const cents = typeof text === "string" ? parseForeignAmount(text) : null;
  if (cents === null) return { kind: "error", field: "amount", message: FOREIGN_AMOUNT_REQUIRED };
  return { kind: "foreign", patch: { foreign_currency: choice, foreign_amount: cents } };
}

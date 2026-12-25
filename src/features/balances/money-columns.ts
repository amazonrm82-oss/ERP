import { z } from "zod";

// PAY-03 / BAL-02 for payment recorders who are not owners or admins (backlog 14): what public.customer_money_columns
// answers for one page of contacts or companies. The database holds the rule (each figure is the person's own card
// answer, under BAL-01's partial rule); this file only reads it. Pure, unit tested.

/** A list cell of money: an amount, or "partial" when the customer has a row the person does not read (no figure at all). */
export type MoneyCell = number | "partial";

/** The text of a partial money cell, and its explanation. */
export const PARTIAL_MONEY_TEXT = "חלקי";
export const PARTIAL_MONEY_TITLE = "יש ללקוח מסמכים או תשלומים שאין לך הרשאה לראות, ולכן לא מוצג סכום.";

const amount = z.coerce.number().int().nonnegative().nullable();
const answerSchema = z.union([
  z.object({ allowed: z.literal(false) }),
  z.object({
    allowed: z.literal(true),
    rows: z.array(z.object({ id: z.string(), partial: z.boolean(), debt: amount, overdue_debt: amount, credit: amount })).max(200),
  }),
]);

export type MoneyColumnRows = Map<string, { partial: boolean; debt: number | null; overdueDebt: number | null; credit: number | null }>;

/** The answer of public.customer_money_columns; a shape it does not know throws (FXC-12). No right = no rows. */
export function parseMoneyColumns(raw: unknown): MoneyColumnRows {
  const parsed = answerSchema.parse(raw);
  const result: MoneyColumnRows = new Map();
  if (!parsed.allowed) return result;
  for (const row of parsed.rows) {
    result.set(row.id, { partial: row.partial, debt: row.debt, overdueDebt: row.overdue_debt, credit: row.credit });
  }
  return result;
}

/** The credit cell of a row: "partial", the amount, or nothing (not read, or the credit is not in the plan). */
export function creditCell(row: { partial: boolean; credit: number | null } | undefined): MoneyCell | undefined {
  if (!row) return undefined;
  if (row.partial) return "partial";
  return row.credit === null ? undefined : row.credit;
}

/** The debt cells of a row: "partial", the open and overdue amounts, or nothing. */
export function debtCell(row: { partial: boolean; debt: number | null; overdueDebt: number | null } | undefined): { open: number; overdue: number } | "partial" | undefined {
  if (!row) return undefined;
  if (row.partial) return "partial";
  return row.debt === null ? undefined : { open: row.debt, overdue: row.overdueDebt ?? 0 };
}

/** A money column's header for a payment recorder who is not an owner or admin: shown, never sorted or filtered. */
export const MONEY_SORT_TEXT = "מיון וסינון לפי עמודה זו זמינים לבעלים ולמנהלי מערכת";

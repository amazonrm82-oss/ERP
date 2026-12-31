import { z } from "zod";

// EXP-02: what public.deal_profitability / public.deal_profit_report answer, read through zod (FXC-12's rule: a
// report's answer is parsed before it is shaped).

const money = z.number();

export const dealProfitSchema = z.union([
  z.object({ allowed: z.literal(false) }),
  z.object({ allowed: z.literal(true), deal_id: z.null() }),
  z.object({
    allowed: z.literal(true),
    deal_id: z.string(),
    revenue: money,
    revenue_source: z.enum(["lines", "amount", "none"]),
    lines: z.number(),
    costed_lines: z.number(),
    product_cost: money,
    expenses: money,
    expense_count: z.number(),
    profit: money,
    margin_bp: z.number().nullable(),
  }),
]);
export type DealProfit = z.infer<typeof dealProfitSchema>;

// EXP-02: what public.project_profitability answers. 'no_deal': the project has no deal; 'none': its deal has neither lines
// nor an amount; 'hidden': the project's deal is not readable (or is in the recycle bin), so revenue, product cost and
// profit are null and never shown as a partial figure. Expenses are those linked to the project (as the budget card).
export const projectProfitSchema = z.union([
  z.object({ allowed: z.literal(false) }),
  z.object({
    allowed: z.literal(true),
    project_id: z.string(),
    deal_id: z.string().nullable(),
    revenue: money.nullable(),
    revenue_source: z.enum(["lines", "amount", "none", "no_deal", "hidden"]),
    lines: z.number(),
    costed_lines: z.number(),
    product_cost: money.nullable(),
    expenses: money,
    expense_count: z.number(),
    profit: money.nullable(),
    margin_bp: z.number().nullable(),
    currency: z.literal("ILS"),
  }),
]);
export type ProjectProfit = z.infer<typeof projectProfitSchema>;

/** The line under a project's profit figures: where the revenue comes from and what is left out. */
export function projectProfitNote(profit: Extract<ProjectProfit, { allowed: true }>): string {
  const source =
    profit.revenue_source === "hidden"
      ? "אין לכם גישה לעסקה של הפרויקט, ולכן אי אפשר לחשב את הרווח."
      : profit.revenue_source === "no_deal"
        ? "לפרויקט אין עסקה, ולכן אין לו הכנסה."
        : profit.revenue_source === "none" || (profit.revenue_source === "amount" && profit.revenue === 0)
          ? "לעסקה אין שורות מוצר וגם לא סכום."
          : profit.revenue_source === "amount"
            ? "לעסקה אין שורות מוצר, ולכן ההכנסה היא הסכום של העסקה."
            : 'ההכנסה היא סכום השורות של העסקה לפני מע"מ.';
  const uncosted = profit.lines - profit.costed_lines;
  const lines = uncosted > 0 ? ` ${uncosted === 1 ? "לשורה אחת" : `ל-${uncosted} שורות`} אין עלות, והן נספרות בלי עלות.` : "";
  return `${source}${lines} הוצאות נספרות לפני מע"מ כשהעסק גובה מע"מ.`;
}

const rowSchema = z.object({
  deal_id: z.string(),
  name: z.string(),
  revenue: money,
  revenue_source: z.enum(["lines", "amount", "none"]),
  lines: z.number(),
  costed_lines: z.number(),
  product_cost: money,
  expenses: money,
  expense_count: z.number(),
  profit: money,
  margin_bp: z.number().nullable(),
});

export const profitReportSchema = z.union([
  z.object({ allowed: z.literal(false) }),
  z.object({
    allowed: z.literal(true),
    totals: z.object({
      deals: z.number(),
      more: z.boolean(),
      revenue: money,
      product_cost: money,
      expenses: money,
      profit: money,
      uncosted_lines: z.number(),
      deals_by_amount: z.number(),
      expenses_without_deal: money,
      expenses_without_deal_count: z.number(),
    }),
    rows: z.array(rowSchema),
  }),
]);
export type ProfitReport = z.infer<typeof profitReportSchema>;
export type ProfitRow = z.infer<typeof rowSchema>;

/** "42.5%" from basis points, or "—" when there is no revenue. */
export function marginText(marginBp: number | null): string {
  return marginBp === null ? "—" : `${(marginBp / 100).toLocaleString("he-IL", { maximumFractionDigits: 1 })}%`;
}

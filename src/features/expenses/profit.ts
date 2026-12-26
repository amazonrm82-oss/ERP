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

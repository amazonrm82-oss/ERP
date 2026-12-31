import { describe, expect, it } from "vitest";

import { projectProfitNote, projectProfitSchema } from "@/features/expenses/profit";

// EXP-02: public.project_profitability's answer read through zod, and the line under the figures.
describe("project profitability (EXP-02)", () => {
  const base = {
    allowed: true as const,
    project_id: "00000000-0000-4000-8000-000000000001",
    deal_id: "00000000-0000-4000-8000-000000000002",
    revenue: 100000,
    revenue_source: "lines" as const,
    lines: 2,
    costed_lines: 1,
    product_cost: 24000,
    expenses: 15000,
    expense_count: 2,
    profit: 61000,
    margin_bp: 6100,
    currency: "ILS" as const,
  };

  it("parses the answer, a refusal and a hidden deal", () => {
    expect(projectProfitSchema.parse(base)).toEqual(base);
    expect(projectProfitSchema.parse({ allowed: false })).toEqual({ allowed: false });
    const hidden = { ...base, deal_id: null, revenue: null, revenue_source: "hidden", product_cost: null, profit: null, margin_bp: null, lines: 0, costed_lines: 0 };
    expect(projectProfitSchema.parse(hidden)).toEqual(hidden);
    expect(() => projectProfitSchema.parse({ ...base, revenue_source: "other" })).toThrow();
  });

  it("says where the revenue comes from and what has no cost", () => {
    expect(projectProfitNote(base)).toBe('ההכנסה היא סכום השורות של העסקה לפני מע"מ. לשורה אחת אין עלות, והן נספרות בלי עלות. הוצאות נספרות לפני מע"מ כשהעסק גובה מע"מ.');
    expect(projectProfitNote({ ...base, revenue_source: "no_deal", lines: 0, costed_lines: 0 })).toContain("לפרויקט אין עסקה");
    // a deal with no lines and no amount is not "no deal"
    expect(projectProfitNote({ ...base, revenue_source: "none", lines: 0, costed_lines: 0 })).toContain("לעסקה אין שורות מוצר וגם לא סכום");
    expect(projectProfitNote({ ...base, revenue_source: "none", lines: 0, costed_lines: 0 })).not.toContain("לפרויקט אין עסקה");
    expect(projectProfitNote({ ...base, revenue_source: "hidden", revenue: null, product_cost: null, profit: null })).toContain("אין לכם גישה לעסקה");
    expect(projectProfitNote({ ...base, revenue_source: "amount", lines: 0, costed_lines: 0 })).toContain("הסכום של העסקה");
    // an empty deal (no lines, amount 0) says so, as the deal card
    expect(projectProfitNote({ ...base, revenue_source: "amount", revenue: 0, lines: 0, costed_lines: 0 })).toContain("לעסקה אין שורות מוצר וגם לא סכום");
  });
});

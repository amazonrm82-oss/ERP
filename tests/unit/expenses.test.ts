import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { DEFAULT_EXPENSE_CATEGORIES } from "@/features/expenses/categories";
import { expenseNet, monthBounds, monthTitle, parseMonth, shiftMonth, vatPartOf } from "@/features/expenses/month";
import { expenseSchema, supplierColumns } from "@/features/expenses/schema";

const dir = path.join(process.cwd(), "supabase/migrations");
const migration = (suffix: string) => readFileSync(path.join(dir, readdirSync(dir).find((f) => f.endsWith(suffix)) as string), "utf8");

describe("expenses (EXP-01)", () => {
  it("the default categories equal app.seed_expense_categories()", () => {
    const body = migration("_expenses.sql");
    const values = /from \(values ([\s\S]*?)\) as d\(name, pos\)/.exec(body)?.[1] ?? "";
    const names = [...values.matchAll(/\('([^']+)', (\d+)\)/g)].map((m) => m[1]);
    expect(names).toEqual([...DEFAULT_EXPENSE_CATEGORIES]);
  });

  it("months: parse, bounds, shift and title", () => {
    expect(parseMonth("2026-12")).toBe("2026-12");
    expect(parseMonth("2026-13")).toBeNull();
    expect(parseMonth("26-01")).toBeNull();
    expect(parseMonth(undefined)).toBeNull();
    expect(monthBounds("2026-12")).toEqual({ from: "2026-12-01", to: "2027-01-01" });
    expect(monthBounds("2026-02")).toEqual({ from: "2026-02-01", to: "2026-03-01" });
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(monthTitle("2026-12")).toBe("דצמבר 2026");
  });

  it("the VAT part of an amount that includes VAT, half up in agorot", () => {
    expect(vatPartOf(11800, 1800)).toBe(1800);
    expect(vatPartOf(100, 1800)).toBe(15);
    expect(vatPartOf(100, 0)).toBe(0);
    expect(expenseNet(11800, 1800, true)).toBe(10000);
    expect(expenseNet(11800, 1800, null)).toBe(10000);
    expect(expenseNet(11800, 1800, false)).toBe(11800);
  });

  it("the form: a positive amount, VAT not above it, exactly the supplier kind picked", () => {
    const base = { spent_on: "2026-12-01", amount: "118", vat_mode: "manual", vat: "18", supplier_kind: "name", supplier_name: "ספק" };
    const ok = expenseSchema.safeParse(base);
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect(ok.data.amount).toBe(11800);
      expect(supplierColumns({ ...ok.data, supplier_company_id: "00000000-0000-4000-8000-000000000001" })).toEqual({ supplier_company_id: null, supplier_contact_id: null, supplier_name: "ספק" });
    }
    expect(expenseSchema.safeParse({ ...base, amount: "" }).success).toBe(false);
    expect(expenseSchema.safeParse({ ...base, vat: "200" }).success).toBe(false);
    expect(expenseSchema.safeParse({ ...base, spent_on: "" }).success).toBe(false);
  });
});

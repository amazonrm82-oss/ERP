import { describe, expect, it } from "vitest";

import { actualAgorot, budgetUsedPercent, minutesToHours, projectBudgetFrom } from "@/features/projects/budget";

const base = {
  allowed: true,
  budget_hours: "20.00",
  budget_agorot: 500000,
  hourly_rate_agorot: 20000,
  minutes: 600,
  billable_minutes: 300,
  billed_minutes: 120,
  hours_partial: false,
  hours_worth_agorot: 200000,
  costs_shown: true,
  expenses_agorot: 50000,
  expense_count: 2,
  sold_agorot: 800000,
  currency: "ILS",
};

describe("PRJ-06: budget vs actual of a project", () => {
  it("reads the database's answer", () => {
    const b = projectBudgetFrom(base);
    expect(b).toMatchObject({ budgetHours: 20, budgetAgorot: 500000, minutes: 600, hoursWorthAgorot: 200000, expensesAgorot: 50000, soldAgorot: 800000 });
    expect(projectBudgetFrom({ allowed: false })).toBeNull();
    expect(projectBudgetFrom({ ...base, minutes: "x" })).toBeNull();
    expect(projectBudgetFrom(null)).toBeNull();
  });

  it("never shows expenses without the cost rights", () => {
    const b = projectBudgetFrom({ ...base, costs_shown: false, expenses_agorot: 999 });
    expect(b?.expensesAgorot).toBeNull();
    expect(b && actualAgorot(b)).toBeNull();
  });

  it("adds the hours' worth and the expenses only when both are known", () => {
    const b = projectBudgetFrom(base)!;
    expect(actualAgorot(b)).toBe(250000);
    expect(actualAgorot({ ...b, hoursPartial: true })).toBeNull();
    expect(actualAgorot({ ...b, hoursWorthAgorot: null })).toBeNull();
    expect(actualAgorot({ ...b, hoursWorthAgorot: null, minutes: 0 })).toBe(50000);
  });

  it("works out percents and hours", () => {
    expect(budgetUsedPercent(10, 20)).toBe(50);
    expect(budgetUsedPercent(30, 20)).toBe(150);
    expect(budgetUsedPercent(5, null)).toBeNull();
    expect(minutesToHours(130)).toBe(2.17);
  });
});

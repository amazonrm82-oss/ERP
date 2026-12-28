// PRJ-06: budget vs actual of a project, the pure part (no database): reading public.project_budget's answer and the
// lines the card shows. Shared by the page and the unit tests.

export type ProjectBudget = {
  budgetHours: number | null;
  budgetAgorot: number | null;
  hourlyRateAgorot: number | null;
  minutes: number;
  billableMinutes: number;
  billedMinutes: number;
  hoursPartial: boolean;
  hoursWorthAgorot: number | null;
  costsShown: boolean;
  expensesAgorot: number | null;
  expenseCount: number | null;
  soldAgorot: number | null;
};

const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)) ? Number(value) : null);

/** public.project_budget's answer, or null when it is not allowed or not of the expected shape. */
export function projectBudgetFrom(data: unknown): ProjectBudget | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const d = data as Record<string, unknown>;
  if (d.allowed !== true) return null;
  const minutes = num(d.minutes);
  if (minutes === null || typeof d.hours_partial !== "boolean" || typeof d.costs_shown !== "boolean") return null;
  return {
    budgetHours: num(d.budget_hours),
    budgetAgorot: num(d.budget_agorot),
    hourlyRateAgorot: num(d.hourly_rate_agorot),
    minutes,
    billableMinutes: num(d.billable_minutes) ?? 0,
    billedMinutes: num(d.billed_minutes) ?? 0,
    hoursPartial: d.hours_partial,
    hoursWorthAgorot: num(d.hours_worth_agorot),
    costsShown: d.costs_shown,
    expensesAgorot: d.costs_shown ? num(d.expenses_agorot) : null,
    expenseCount: d.costs_shown ? num(d.expense_count) : null,
    soldAgorot: num(d.sold_agorot),
  };
}

/** Percent of a budget used (rounded, may pass 100), or null without a budget. */
export function budgetUsedPercent(used: number, budget: number | null): number | null {
  if (budget === null || budget <= 0) return null;
  return Math.round((used / budget) * 100);
}

/**
 * The money spent on the project as far as the card knows it: the hours' worth at the project's rate plus the expenses
 * before VAT. Null when a part is unknown (no rate, hours the reader does not see, or no cost rights while there may be
 * expenses), so the card never shows a sum that leaves something out quietly.
 */
export function actualAgorot(budget: ProjectBudget): number | null {
  if (budget.hoursWorthAgorot === null && budget.minutes > 0) return null;
  if (budget.hoursPartial) return null;
  if (!budget.costsShown) return null;
  return (budget.hoursWorthAgorot ?? 0) + (budget.expensesAgorot ?? 0);
}

/** The hours in a budget's unit ("12.5"), from minutes. */
export function minutesToHours(minutes: number): number {
  return Math.round((minutes / 60) * 100) / 100;
}

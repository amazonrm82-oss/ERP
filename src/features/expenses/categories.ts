// EXP-01: the expense categories a business starts with (the 12 October rule: renamed or deleted freely). Mirrors
// app.seed_expense_categories() in migration expenses (tests/unit/expenses.test.ts reads it).
export const DEFAULT_EXPENSE_CATEGORIES = [
  "חומרים וסחורה",
  "שכירות ואחזקה",
  "שיווק ופרסום",
  "רכב ונסיעות",
  "ציוד ותוכנה",
  "שירותים מקצועיים",
  "משרד ותקשורת",
  "אחר",
] as const;

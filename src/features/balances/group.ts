import { z } from "zod";

// BAL-05: what public.company_group_balance answers and how the card words it. The database holds every rule (the
// group, the debt, the credit, the partial view); this file only reads and labels it. Pure, unit tested.

const money = z.coerce.number().int().nonnegative();
const count = z.coerce.number().int().nonnegative();
const company = z.object({ id: z.string(), name: z.string(), parent_id: z.string().nullable() });

const groupSchema = z.union([
  // no rights, a plan key missing, or a company the person does not read
  z.object({ allowed: z.literal(false), feature: z.literal(false).optional() }),
  // more companies than the card adds (the database's cap); the number only to a person who reads every company of it
  z.object({ allowed: z.literal(true), partial: z.literal(false), too_many: z.literal(true), companies_count: count.optional() }),
  // some company or money row of the group is hidden from the person: the names they read, no figure of any kind
  z.object({ allowed: z.literal(true), partial: z.literal(true), companies: z.array(company) }),
  z.object({
    allowed: z.literal(true),
    partial: z.literal(false),
    today: z.string(),
    companies_count: count,
    open_debt: money,
    open_documents: count,
    overdue_debt: money,
    overdue_documents: count,
    credit: money,
    aging: z.object({ current: money, d1_30: money, d31_60: money, d61_90: money, d91_plus: money }),
    companies: z.array(company.extend({ open_debt: money, overdue_debt: money, credit: money })),
  }),
]);
export type GroupBalance = z.infer<typeof groupSchema>;
export type FullGroupBalance = Extract<GroupBalance, { today: string }>;
export type GroupCompanyRow = FullGroupBalance["companies"][number];

/** The answer of public.company_group_balance; a shape it does not know throws (FXC-12). */
export function parseGroupBalance(raw: unknown): GroupBalance {
  return groupSchema.parse(raw);
}

/** Open debt less credit: what the whole group owes (positive) or is owed (negative). */
export function groupNet(group: Pick<FullGroupBalance, "open_debt" | "credit">): number {
  return group.open_debt - group.credit;
}

/** "החברה ועוד חברה אחת" / "החברה ועוד 3 חברות". */
export function groupSizeText(companies: number): string {
  const others = companies - 1;
  if (others <= 0) return "החברה בלבד";
  return others === 1 ? "החברה ועוד חברה אחת שתחתיה" : `החברה ועוד ${others} חברות שתחתיה`;
}

/**
 * The companies in tree order (each under its parent, the root first, siblings in the database's order) with their
 * depth, so the card can indent them. A company whose parent is not in the list is placed at the top level.
 */
export function groupTree<T extends { id: string; parent_id: string | null }>(rows: T[]): Array<T & { depth: number }> {
  const ids = new Set(rows.map((r) => r.id));
  const children = new Map<string | null, T[]>();
  for (const row of rows) {
    const key = row.parent_id !== null && ids.has(row.parent_id) && row !== rows[0] ? row.parent_id : null;
    children.set(key, [...(children.get(key) ?? []), row]);
  }
  const out: Array<T & { depth: number }> = [];
  const seen = new Set<string>();
  const walk = (key: string | null, depth: number) => {
    for (const row of children.get(key) ?? []) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      out.push({ ...row, depth });
      walk(row.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

export const GROUP_PARTIAL_TEXT =
  "חלק מהחברות או מהמסמכים והתשלומים בקבוצה מוסתרים ממך, ולכן אין סכום מאוחד.";

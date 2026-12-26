import { z } from "zod";

// CMS-01 .. CMS-05: commission plans, splits and the monthly statement. Mirrors migrations commissions and
// commission_statements (the closed lists below equal the check constraints; tests/unit/commissions.test.ts reads them).

export const COMMISSION_BASES = ["won_deal", "document", "payment"] as const;
export type CommissionBasis = (typeof COMMISSION_BASES)[number];

export const COMMISSION_KINDS = ["percent_revenue", "percent_profit", "fixed_per_deal", "tiers"] as const;
export type CommissionKind = (typeof COMMISSION_KINDS)[number];

export const BASIS_LABELS: Record<CommissionBasis, string> = {
  won_deal: "עסקה שנסגרה בהצלחה",
  document: "חשבונית שהופקה",
  payment: "תשלום שהתקבל",
};

export const KIND_LABELS: Record<CommissionKind, string> = {
  percent_revenue: "אחוז מההכנסה",
  percent_profit: "אחוז מהרווח",
  fixed_per_deal: "סכום קבוע לעסקה",
  tiers: "מדרגות לפי סך החודש",
};

/** Percent of profit and a fixed amount per deal exist only on won deals (commission_plans_basis_kind). */
export function kindFitsBasis(kind: CommissionKind, basis: CommissionBasis): boolean {
  return (kind !== "percent_profit" && kind !== "fixed_per_deal") || basis === "won_deal";
}

/** Product and category rates fit only percent plans of won deals (app.commission_plan_rules_guard). */
export function planTakesRules(kind: CommissionKind, basis: CommissionBasis): boolean {
  return (kind === "percent_revenue" || kind === "percent_profit") && basis === "won_deal";
}

export const PLAN_NAME_MAX = 80;
export const PLANS_MAX = 50;
export const TIERS_MAX = 10;

/** Basis points from a typed percent ("12.5" -> 1250); null when not a percent between 0 and 100 with up to 2 decimals. */
export function percentToBp(raw: string): number | null {
  const text = raw.trim();
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(text)) return null;
  const bp = Math.round(Number(text) * 100);
  return bp >= 0 && bp <= 10000 ? bp : null;
}

/** "12.5%" from basis points. */
export function bpText(bp: number | null | undefined): string {
  if (bp === null || bp === undefined) return "";
  const percent = bp / 100;
  return `${Number.isInteger(percent) ? percent : percent.toFixed(2).replace(/0$/, "")}%`;
}

/** Agorot from typed shekels ("1,250.50" -> 125050); null when not a non-negative amount. */
export function shekelsToAgorot(raw: string): number | null {
  const text = raw.trim().replace(/,/g, "");
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(text)) return null;
  return Math.round(Number(text) * 100);
}

export type Tier = { from_agorot: number; rate_bp: number };

/** The database's rule (app.commission_tiers_ok): 1..10 steps, the first from 0, strictly rising, rates 0..100%. */
export function tiersOk(tiers: readonly Tier[]): boolean {
  if (tiers.length < 1 || tiers.length > TIERS_MAX) return false;
  let previous = -1;
  for (const [index, tier] of tiers.entries()) {
    if (!Number.isInteger(tier.from_agorot) || !Number.isInteger(tier.rate_bp)) return false;
    if (tier.rate_bp < 0 || tier.rate_bp > 10000) return false;
    if (index === 0 && tier.from_agorot !== 0) return false;
    if (tier.from_agorot <= previous) return false;
    previous = tier.from_agorot;
  }
  return true;
}

/** The month as its first day, "YYYY-MM-01"; null when malformed. */
export function monthStart(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const match = /^(\d{4})-(\d{2})(?:-01)?$/.exec(raw.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (year < 2000 || year > 2100 || month < 1 || month > 12) return null;
  return `${match[1]}-${match[2]}-01`;
}

/** A "YYYY-MM-01" moved by whole months. */
export function shiftMonth(month: string, by: number): string {
  const [year, mon] = month.split("-").map(Number);
  const index = year * 12 + (mon - 1) + by;
  const y = Math.floor(index / 12);
  const m = (index % 12) + 1;
  return `${y}-${String(m).padStart(2, "0")}-01`;
}

/** "דצמבר 2026" */
export function monthLabel(month: string): string {
  const [year, mon] = month.split("-").map(Number);
  return new Intl.DateTimeFormat("he-IL", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(year, mon - 1, 15)));
}

const line = z.object({
  key: z.string(),
  kind: z.enum(["deal", "document", "payment", "refund"]),
  id: z.string(),
  deal_id: z.string().nullable().optional(),
  label: z.string().nullable().optional(),
  date: z.string().nullable().optional(),
  doc_type: z.string().nullable().optional(),
  number: z.string().nullable().optional(),
  method: z.string().nullable().optional(),
  revenue_agorot: z.number().nullable().optional(),
  // taken out for a caller without cost rights on a profit plan
  basis_agorot: z.number().nullable().optional(),
  rate_bp: z.number().nullable().optional(),
  share_bp: z.number().nullable().optional(),
  // left out while an open profit month waits for an approver with cost rights (costs_pending)
  amount_agorot: z.number().optional(),
  uncosted_lines: z.number().nullable().optional(),
});

const adjustment = z.object({
  month: z.string(),
  key: z.string(),
  kind: z.enum(["deal", "document", "payment", "refund"]).nullable().optional(),
  id: z.string().nullable().optional(),
  deal_id: z.string().nullable().optional(),
  label: z.string().nullable().optional(),
  date: z.string().nullable().optional(),
  doc_type: z.string().nullable().optional(),
  number: z.string().nullable().optional(),
  method: z.string().nullable().optional(),
  reason: z.enum(["removed", "changed"]),
  amount_agorot: z.number(),
});

const plan = z.object({
  id: z.string().optional(),
  name: z.string(),
  basis: z.enum(COMMISSION_BASES),
  kind: z.enum(COMMISSION_KINDS),
  rate_bp: z.number().nullable().optional(),
  fixed_agorot: z.number().nullable().optional(),
  tiers: z.array(z.object({ from_agorot: z.number(), rate_bp: z.number() })).nullable().optional(),
});

export const statementSchema = z.object({
  status: z.enum(["open", "approved"]),
  plan: plan.nullable(),
  items: z.array(line),
  adjustments: z.array(adjustment),
  items_agorot: z.number().nullable(),
  adjustments_agorot: z.number().nullable(),
  total_agorot: z.number().nullable(),
  costs_pending: z.boolean(),
  // the caller has cost rights but does not read every deal line of the month
  costs_partial: z.boolean(),
  approved_at: z.string().nullable().optional(),
  approved_by: z.string().nullable().optional(),
  month_ended: z.boolean(),
  may_approve: z.boolean(),
  costs_shown: z.boolean(),
});
export type CommissionStatement = z.infer<typeof statementSchema>;
export type CommissionLine = z.infer<typeof line>;
export type CommissionAdjustment = z.infer<typeof adjustment>;

export const overviewSchema = z.array(
  z.object({
    user_id: z.string(),
    name: z.string(),
    status: z.enum(["open", "approved"]),
    plan_name: z.string().nullable(),
    lines: z.number(),
    total_agorot: z.number().nullable(),
    may_approve: z.boolean(),
  }),
);
export type CommissionOverviewRow = z.infer<typeof overviewSchema>[number];

const DOC_LABELS: Record<string, string> = {
  tax_invoice: "חשבונית מס",
  tax_invoice_receipt: "חשבונית מס קבלה",
  credit_invoice: "חשבונית זיכוי",
};

/** What a line is, in words ("עסקה: X", "חשבונית מס 105", "תשלום", "החזר תשלום"). */
export function lineTitle(item: { kind?: string | null; label?: string | null; doc_type?: string | null; number?: string | null }): string {
  switch (item.kind) {
    case "deal":
      return item.label ? `עסקה: ${item.label}` : "עסקה";
    case "document":
      return [DOC_LABELS[item.doc_type ?? ""] ?? "מסמך", item.number].filter(Boolean).join(" ");
    case "payment":
      return item.label ? `תשלום, עסקה: ${item.label}` : "תשלום";
    case "refund":
      return item.label ? `החזר תשלום, עסקה: ${item.label}` : "החזר תשלום";
    default:
      return "שורה";
  }
}

/** The CSV rows of a statement (amounts in shekels; the basis and rate only where the statement carries them). */
export function statementRows(statement: CommissionStatement): string[][] {
  const shekels = (agorot: number | null | undefined) => (agorot === null || agorot === undefined ? "" : (agorot / 100).toFixed(2));
  const rows: string[][] = [["סוג", "תיאור", "תאריך", "הכנסה", "בסיס", "אחוז", "חלק", "עמלה"]];
  for (const item of statement.items) {
    rows.push([
      "שורה",
      lineTitle(item),
      item.date ?? "",
      shekels(item.revenue_agorot),
      shekels(item.basis_agorot),
      bpText(item.rate_bp),
      bpText(item.share_bp),
      shekels(item.amount_agorot),
    ]);
  }
  for (const adjustment of statement.adjustments) {
    rows.push(["קיזוז", `${lineTitle(adjustment)} (${monthLabel(adjustment.month)})`, adjustment.date ?? "", "", "", "", "", shekels(adjustment.amount_agorot)]);
  }
  rows.push(["סה\"כ", "", "", "", "", "", "", shekels(statement.total_agorot)]);
  return rows;
}

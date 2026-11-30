import { z } from "zod";

import { formatMoney } from "@/lib/format";

import { DATE_BUCKET_LABELS, type RbView } from "./catalog";

// RPT-04: the answer of public.custom_report_run, checked before it is shown (FXC-12's rule for report results).

const num = z.union([z.number(), z.string().regex(/^-?\d+(\.\d+)?$/).transform(Number)]);

const row = z.object({
  k1: z.string().nullable(),
  l1: z.string().nullable(),
  k2: z.string().nullable(),
  l2: z.string().nullable(),
  value: num.nullable(),
});

const metric = z.object({ fn: z.enum(["count", "sum", "avg", "median"]), field: z.string().nullable().optional(), money: z.boolean() });

export const runAnswerSchema = z.union([
  z.object({ allowed: z.literal(false) }),
  z.object({
    allowed: z.literal(true),
    view: z.literal("number"),
    metric,
    current: num.nullable(),
    previous: num.nullable(),
    period: z.object({ from: z.string(), to: z.string() }),
    previous_period: z.object({ from: z.string(), to: z.string() }),
    period_cut: z.boolean().optional(),
    team_applied: z.boolean(),
    pipeline_applied: z.boolean(),
  }),
  z.object({
    allowed: z.literal(true),
    view: z.enum(["table", "bars", "line", "funnel"]),
    metric,
    groups: z.array(z.object({ key: z.string(), kind: z.string(), bucket: z.string().nullable().optional() })),
    rows: z.array(row),
    more: z.boolean(),
    total: num.nullable(),
    // tasks and meetings always read one range of their date field (cut to its last days when longer)
    period: z.object({ from: z.string(), to: z.string() }).nullable().optional(),
    period_cut: z.boolean().optional(),
    team_applied: z.boolean(),
    pipeline_applied: z.boolean(),
  }),
]);

export type RunAnswer = z.infer<typeof runAnswerSchema>;
export type RunRow = z.infer<typeof row>;
export type RunGroup = { key: string; kind: string; bucket?: string | null };

/** A value of the report's metric as text: money in shekels, a count whole, an average with up to two decimals. */
export function formatMetricValue(value: number | null, money: boolean): string {
  if (value === null || Number.isNaN(value)) return "—";
  if (money) return formatMoney(Math.round(value));
  return new Intl.NumberFormat("he-IL", { maximumFractionDigits: 2 }).format(value);
}

const MONTHS = ["ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני", "יולי", "אוגוסט", "ספטמבר", "אוקטובר", "נובמבר", "דצמבר"];

/** The label of a date bucket's key (YYYY-MM-DD): a month by name, a week by its Sunday, a day as a date. */
export function bucketLabel(key: string, bucket: string | null | undefined): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) return key;
  const [, y, m, d] = match;
  if (bucket === "month") return `${MONTHS[Number(m) - 1]} ${y}`;
  if (bucket === "week") return `שבוע מ-${Number(d)}.${Number(m)}.${y}`;
  return `${Number(d)}.${Number(m)}.${y}`;
}

export const EMPTY_GROUP_LABEL = "ללא";

/**
 * The text of a group key: the name the database read (statuses, stages, people), else a fixed choice's label,
 * else a date bucket, else the stored value itself; an empty group is "ללא".
 */
export function groupLabel(
  key: string | null,
  dbLabel: string | null,
  group: RunGroup | undefined,
  options: ReadonlyArray<{ value: string; label: string }> | undefined,
  kind?: string,
): string {
  if (key === null || key === "") return EMPTY_GROUP_LABEL;
  if (group?.kind === "date") return bucketLabel(key, group.bucket);
  if (kind === "checkbox") return key === "true" ? "כן" : "לא";
  if (dbLabel) return dbLabel;
  const option = options?.find((o) => o.value === key);
  if (option) return option.label;
  // a list name the viewer may not read (a person's name outside their circle)
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-/.test(key)) return "לא זמין";
  return key;
}

/** The change from the previous period, as text ("עלייה של 12%"), or null when there is nothing to compare. */
export function changeText(current: number | null, previous: number | null): string | null {
  if (current === null || previous === null) return null;
  if (previous === 0) return current === 0 ? "ללא שינוי" : null;
  const percent = Math.round(((current - previous) / Math.abs(previous)) * 100);
  if (percent === 0) return "ללא שינוי";
  return percent > 0 ? `עלייה של ${percent}%` : `ירידה של ${Math.abs(percent)}%`;
}

/** A funnel step's share of the first step, as text, or null for the first. */
export function funnelShare(value: number, first: number, index: number): string | null {
  if (index === 0 || first <= 0) return null;
  return `${Math.round((value / first) * 100)}% מהשלב הראשון`;
}

export const VIEW_NEEDS_GROUP: Record<RbView, boolean> = { table: false, bars: true, line: true, funnel: true, number: false };

export { DATE_BUCKET_LABELS };

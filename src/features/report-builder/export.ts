import type { ReportSection } from "@/features/reports/definitions";

import { METRIC_LABELS } from "./catalog";
import type { RbFieldView } from "./queries";
import { bucketLabel, groupLabel, type RunAnswer } from "./result";
import { splitGroupKey, type RbSpec } from "./spec";

// RPT-04 completions: the file of a saved builder report (CSV / Excel), and the notes about computed fields. Pure, so the
// route and the screen share one shape and the unit test reads it without a database.

type Answer = Extract<RunAnswer, { allowed: true }>;

/** The text of the report's metric ("מספר רשומות", "סכום סכום עסקה"). */
export function metricText(answer: Pick<Answer, "metric">, fields: RbFieldView[]): string {
  const metricField = answer.metric.field ? fields.find((f) => f.key === answer.metric.field) : undefined;
  return answer.metric.fn === "count" ? "מספר רשומות" : `${METRIC_LABELS[answer.metric.fn]} ${metricField?.label ?? ""}`.trim();
}

const fieldOf = (fields: RbFieldView[], groupKey: string) => fields.find((f) => f.key === splitGroupKey(groupKey).field);

/**
 * The answer as report sections (the shape of the built-in reports' export): one table of the groups and the metric, with a
 * total row when there are groups; a number view is two rows, this period and the one before it. Money stays in agorot
 * (csvCell and reportXlsxCell turn it into shekels).
 */
export function customReportSections(answer: Answer, fields: RbFieldView[], title: string): ReportSection[] {
  const kind = answer.metric.money ? "money" : "number";
  const metric = metricText(answer, fields);
  if (answer.view === "number") {
    return [
      {
        title,
        columns: [
          { key: "period", label: "תקופה", kind: "text" },
          { key: "value", label: metric, kind },
        ],
        rows: [
          { period: `${bucketLabel(answer.period.from, "day")} עד ${bucketLabel(answer.period.to, "day")}`, value: answer.current },
          {
            period: `${bucketLabel(answer.previous_period.from, "day")} עד ${bucketLabel(answer.previous_period.to, "day")}`,
            value: answer.previous,
          },
        ],
        empty: "אין נתונים",
      },
    ];
  }
  const [g1, g2] = answer.groups;
  const f1 = g1 ? fieldOf(fields, g1.key) : undefined;
  const f2 = g2 ? fieldOf(fields, g2.key) : undefined;
  const columns: ReportSection["columns"] = [
    ...(g1 ? [{ key: "g1", label: f1?.label ?? "קבוצה", kind: "text" as const }] : []),
    ...(g2 ? [{ key: "g2", label: f2?.label ?? "קבוצה", kind: "text" as const }] : []),
    { key: "value", label: metric, kind },
  ];
  const rows: ReportSection["rows"] = answer.rows.map((row) => ({
    ...(g1 ? { g1: groupLabel(row.k1, row.l1, g1, f1?.options, g1.kind) } : {}),
    ...(g2 ? { g2: groupLabel(row.k2, row.l2, g2, f2?.options, g2.kind) } : {}),
    value: row.value,
  }));
  if (answer.groups.length > 0) {
    rows.push({ ...(g1 ? { g1: 'סה"כ' } : {}), ...(g2 ? { g2: "" } : {}), value: answer.total });
  } else if (rows.length === 0) {
    rows.push({ value: answer.total });
  }
  return [
    {
      title,
      columns,
      rows,
      empty: "אין רשומות שמתאימות לדוח",
      ...(answer.more ? { note: "מוצגות 200 הקבוצות הראשונות בלבד" } : {}),
    },
  ];
}

/** The number of data rows a file holds (the audit entry's count; the total row is not a record group). */
export function customReportRowCount(answer: Answer): number {
  return answer.view === "number" ? 2 : answer.rows.length;
}

/** Every field key the spec reads (the metric's and the filter's). */
export function specFieldKeys(spec: RbSpec): string[] {
  const keys = new Set<string>();
  if (spec.metric.field) keys.add(spec.metric.field);
  for (const group of spec.filter?.groups ?? []) {
    for (const condition of group.conditions) keys.add(condition.field);
  }
  return [...keys];
}

/**
 * FLD-12 in the builder: what a viewer should know when the report reads a computed field. A formula and a roll-up are
 * read from their stored value (a value still being refreshed counts as empty); a roll-up is business-wide and reads empty
 * for a viewer who does not see every record of the business.
 */
export function computedNotes(spec: RbSpec | null | undefined, fields: RbFieldView[]): string[] {
  if (!spec) return [];
  const used = specFieldKeys(spec)
    .map((key) => fields.find((f) => f.key === key))
    .filter((f): f is RbFieldView => !!f?.computed);
  if (used.length === 0) return [];
  const notes = ["שדות מחושבים נקראים מהערך השמור האחרון שלהם; ערך שעדיין מתעדכן נספר כריק."];
  if (used.some((f) => f.computed === "rollup" && f.partial)) {
    notes.push("שדה סיכום נספר רק למי שרואה את כל הרשומות בעסק, ולכן אצלכם ערכיו ריקים.");
  }
  return notes;
}


import { describe, expect, it } from "vitest";

import { computedNotes, customReportRowCount, customReportSections, specFieldKeys } from "@/features/report-builder/export";
import type { RbFieldView } from "@/features/report-builder/queries";
import type { RunAnswer } from "@/features/report-builder/result";
import type { RbSpec } from "@/features/report-builder/spec";

// RPT-04 completions: the file of a saved builder report and the notes about computed fields.

const fields: RbFieldView[] = [
  { key: "status", label: "סטטוס", kind: "select", group: true, options: [{ value: "s1", label: "חדש" }] },
  { key: "created", label: "תאריך יצירה", kind: "date", group: true },
  { key: "budget", label: "תקציב", kind: "number", sum: true, money: true },
  { key: "cf:fx", label: "נוסחה", kind: "number", sum: true, plain: true, computed: "formula" },
  { key: "cf:rx", label: "סיכום", kind: "number", sum: true, plain: true, computed: "rollup", partial: true },
];

type Grouped = Extract<RunAnswer, { allowed: true; view: "table" | "bars" | "line" | "funnel" }>;
type NumberAnswer = Extract<RunAnswer, { allowed: true; view: "number" }>;

const grouped: Grouped = {
  allowed: true,
  view: "table",
  metric: { fn: "sum", field: "budget", money: true },
  groups: [
    { key: "status", kind: "select" },
    { key: "created:month", kind: "date", bucket: "month" },
  ],
  rows: [
    { k1: "s1", l1: null, k2: "2026-03-01", l2: null, value: 150000 },
    { k1: null, l1: null, k2: "2026-04-01", l2: null, value: 2500 },
  ],
  more: true,
  total: 152500,
  team_applied: false,
  pipeline_applied: false,
};

describe("customReportSections", () => {
  it("a grouped answer: one column per group, the metric as money, a total row and the 200-group note", () => {
    const [section] = customReportSections(grouped, fields, "דוח");
    expect(section.columns).toEqual([
      { key: "g1", label: "סטטוס", kind: "text" },
      { key: "g2", label: "תאריך יצירה", kind: "text" },
      { key: "value", label: "סכום תקציב", kind: "money" },
    ]);
    expect(section.rows).toEqual([
      { g1: "חדש", g2: "מרץ 2026", value: 150000 },
      { g1: "ללא", g2: "אפריל 2026", value: 2500 },
      { g1: 'סה"כ', g2: "", value: 152500 },
    ]);
    expect(section.note).toBeTruthy();
    expect(customReportRowCount(grouped)).toBe(2);
  });

  it("a count without groups is one row of the total", () => {
    const [section] = customReportSections({ ...grouped, metric: { fn: "count", money: false }, groups: [], rows: [], more: false, total: 7 }, fields, "דוח");
    expect(section.columns).toEqual([{ key: "value", label: "מספר רשומות", kind: "number" }]);
    expect(section.rows).toEqual([{ value: 7 }]);
  });

  it("a number view: this period and the one before it", () => {
    const answer: NumberAnswer = {
      allowed: true,
      view: "number",
      metric: { fn: "count", money: false },
      current: 12,
      previous: 9,
      period: { from: "2026-12-01", to: "2026-12-30" },
      previous_period: { from: "2026-11-01", to: "2026-11-30" },
      team_applied: false,
      pipeline_applied: false,
    };
    const [section] = customReportSections(answer, fields, "דוח");
    expect(section.rows).toEqual([
      { period: "1.12.2026 עד 30.12.2026", value: 12 },
      { period: "1.11.2026 עד 30.11.2026", value: 9 },
    ]);
    expect(customReportRowCount(answer)).toBe(2);
  });
});

describe("computedNotes", () => {
  const base: RbSpec = { object: "lead", filter: null, groups: [], metric: { fn: "count" }, view: "table" };

  it("nothing when the report reads no computed field", () => {
    expect(computedNotes(base, fields)).toEqual([]);
    expect(computedNotes({ ...base, metric: { fn: "sum", field: "budget" } }, fields)).toEqual([]);
    expect(computedNotes(null, fields)).toEqual([]);
  });

  it("a formula in the metric or the filter: the stored-value line; a partial roll-up adds its own line", () => {
    expect(computedNotes({ ...base, metric: { fn: "sum", field: "cf:fx" } }, fields)).toHaveLength(1);
    const filtered: RbSpec = { ...base, filter: { match: "all", groups: [{ match: "all", conditions: [{ field: "cf:rx", op: "gt", value: "1" }] }] } };
    expect(specFieldKeys(filtered)).toEqual(["cf:rx"]);
    expect(computedNotes(filtered, fields)).toHaveLength(2);
  });
});

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { RB_FIELDS, RB_OBJECTS } from "@/features/report-builder/catalog";
import { moveItem } from "@/features/report-builder/order";
import { bucketLabel, changeText, formatMetricValue, funnelShare, groupLabel, runAnswerSchema } from "@/features/report-builder/result";
import { dashboardFiltersFrom, parseSpec, specFromParams, specToParams, splitGroupKey, type RbSpec } from "@/features/report-builder/spec";

// RPT-04 / RPT-05: the builder's URL and spec, the answer's shape and its labels, and the dashboard's order.

describe("the spec and the builder's URL", () => {
  const spec: RbSpec = {
    object: "deal",
    filter: { match: "all", groups: [{ match: "any", conditions: [{ field: "amount", op: "gt", value: "100" }] }] },
    groups: ["stage", "created:month"],
    metric: { fn: "sum", field: "amount" },
    view: "table",
    date_field: "closed",
    period_days: 90,
  };

  it("goes to the URL and back unchanged", () => {
    expect(specFromParams(specToParams(spec))).toEqual(spec);
    expect(parseSpec(JSON.parse(JSON.stringify(spec)))).toEqual(spec);
  });

  it("drops what it does not know and falls back to a count of leads in a table", () => {
    expect(specFromParams({})).toEqual({ object: "lead", filter: null, groups: [], metric: { fn: "count" }, view: "table" });
    expect(specFromParams({ o: "users", v: "pie", m: "sum", g1: "x; drop", p: "9999" })).toEqual({
      object: "lead",
      filter: null,
      groups: [],
      metric: { fn: "count" },
      view: "table",
    });
    // a number has no groups; a funnel one; the same group twice once
    expect(specFromParams({ v: "number", g1: "status" }).groups).toEqual([]);
    expect(specFromParams({ v: "funnel", g1: "status", g2: "owner" }).groups).toEqual(["status"]);
    expect(specFromParams({ g1: "status", g2: "status" }).groups).toEqual(["status"]);
    expect(parseSpec({ object: "lead", groups: ["a", "b", "c"] })).toBeNull();
  });

  it("splits a date group into its field and bucket", () => {
    expect(splitGroupKey("created:week")).toEqual({ field: "created", bucket: "week" });
    expect(splitGroupKey("cf:size")).toEqual({ field: "cf:size", bucket: null });
  });

  it("reads the dashboard's filters only when well formed", () => {
    const team = "11111111-2222-4333-8444-555555555555";
    expect(dashboardFiltersFrom({ from: "2026-01-01", to: "2026-01-31", team, pipeline: "x" })).toEqual({ from: "2026-01-01", to: "2026-01-31", team_id: team });
    expect(dashboardFiltersFrom({ from: "2026-02-01", to: "2026-01-31" })).toEqual({});
    expect(dashboardFiltersFrom({ from: "2026-02-01" })).toEqual({});
  });
});

describe("the answer and its labels", () => {
  it("accepts the run's answer, numbers as text included", () => {
    const parsed = runAnswerSchema.parse({
      allowed: true,
      view: "bars",
      metric: { fn: "sum", field: "amount", money: true },
      groups: [{ key: "stage", kind: "select", bucket: null }],
      rows: [{ k1: "a", l1: "חדש", k2: null, l2: null, value: "1500.00" }],
      more: false,
      total: 1500,
      team_applied: false,
      pipeline_applied: true,
    });
    expect(parsed.allowed && parsed.view !== "number" ? parsed.rows[0].value : null).toBe(1500);
    expect(runAnswerSchema.safeParse({ allowed: true, view: "pie" }).success).toBe(false);
  });

  it("labels groups: the database's name, a fixed choice, a date bucket, a checkbox, an empty group", () => {
    const options = [{ value: "won", label: "נסגרה בהצלחה" }];
    expect(groupLabel("x", "שלב א", { key: "stage", kind: "select" }, undefined)).toBe("שלב א");
    expect(groupLabel("won", null, { key: "status", kind: "select" }, options)).toBe("נסגרה בהצלחה");
    expect(groupLabel("2026-03-01", null, { key: "created:month", kind: "date", bucket: "month" }, undefined)).toBe("מרץ 2026");
    expect(groupLabel("true", null, { key: "converted", kind: "checkbox" }, undefined, "checkbox")).toBe("כן");
    expect(groupLabel(null, null, { key: "owner", kind: "user" }, undefined)).toBe("ללא");
    expect(groupLabel("11111111-2222-4333-8444-555555555555", null, { key: "owner", kind: "user" }, undefined)).toBe("לא זמין");
    expect(bucketLabel("2026-11-01", "week")).toBe("שבוע מ-1.11.2026");
  });

  it("formats values, the change from the previous period and a funnel step's share", () => {
    expect(formatMetricValue(150000, true)).toContain("1,500");
    expect(formatMetricValue(2.456, false)).toBe("2.46");
    expect(formatMetricValue(null, false)).toBe("—");
    expect(changeText(120, 100)).toBe("עלייה של 20%");
    expect(changeText(50, 100)).toBe("ירידה של 50%");
    expect(changeText(0, 0)).toBe("ללא שינוי");
    expect(changeText(5, 0)).toBeNull();
    expect(funnelShare(25, 100, 1)).toBe("25% מהשלב הראשון");
    expect(funnelShare(100, 100, 0)).toBeNull();
  });
});

describe("the dashboard's order", () => {
  it("moves one widget and leaves the rest in order", () => {
    expect(moveItem(["a", "b", "c", "d"], 0, 2)).toEqual(["b", "c", "a", "d"]);
    expect(moveItem(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
    expect(moveItem(["a", "b"], 1, 2)).toEqual(["a", "b"]);
  });
});

describe("the catalog and the migration", () => {
  it("every built-in key of the screen is in the migration's catalog", () => {
    // the latest migration that defines the catalog (021411, then the timeline object's)
    const dir = path.resolve(__dirname, "../../supabase/migrations");
    const latest = readdirSync(dir)
      .filter((f) => f.endsWith(".sql"))
      .sort()
      .filter((f) => readFileSync(path.join(dir, f), "utf8").includes("create or replace function app.report_builder_builtin("))
      .at(-1) as string;
    const sql = readFileSync(path.join(dir, latest), "utf8");
    for (const object of RB_OBJECTS) {
      for (const field of RB_FIELDS[object]) expect(sql, `${object}.${field.key}`).toContain(`('${object}', '${field.key}',`);
    }
  });
});

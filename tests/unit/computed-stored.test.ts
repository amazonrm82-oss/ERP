import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { computedListColumn, computedSortColumns, ROLLUP_PARTIAL_NOTE } from "@/features/computed-fields/config";
import { createComputedJobHandler, parseComputedRunAnswer } from "@/features/computed-fields/job-handler";
import { numberingText, parseNumberingRuns } from "@/features/computed-fields/numbering";
import { sortableField, type FieldDefinition } from "@/features/custom-fields/types";
import { displayCustomFields } from "@/features/custom-fields/values";
import type { ClaimedJob } from "@/features/jobs/registry";
import { sortColumn } from "@/lib/sort";

const root = join(__dirname, "../..");
const job: ClaimedJob = { id: "j", lease: "l", kind: "computed.refresh", organization_id: "00000000-0000-0000-0000-000000000000", payload: { object_type: "deal" }, attempt: 1 };

const field = (over: Partial<FieldDefinition>): FieldDefinition => ({
  id: "f",
  key: "total",
  label: "סך",
  type: "formula",
  options: [],
  isRequired: false,
  isActive: true,
  helpText: null,
  ...over,
});

/** FLD-12 follow-up (owner (540) ב, (542) ב, (543) ב). */
describe("stored computed values (FLD-12)", () => {
  it("the job handler: done finishes, more and wait hand back, a refusal ends it, stale tries again", async () => {
    const handler = (answer: unknown) => createComputedJobHandler({ run: async () => answer });
    expect(await handler({ status: "done" })(job)).toEqual({ status: "done" });
    expect(await handler({ status: "more" })(job)).toEqual({ status: "yield" });
    expect(await handler({ status: "wait" })(job)).toEqual({ status: "yield" });
    expect(await handler({ refused: "gone" })(job)).toEqual({ status: "failed", error: "refused gone", final: true });
    expect(await handler({ refused: "stale" })(job)).toEqual({ status: "failed", error: "stale lease" });
    expect((await handler({ what: 1 })(job)).status).toBe("failed");
    expect(parseComputedRunAnswer({ refused: "Bad Code!" })).toBeNull();
    expect(parseComputedRunAnswer(null)).toBeNull();
  });

  it("a formula sorts and filters by its stored value; a roll-up only for a reader who sees every record", () => {
    const formula = field({});
    const partial = field({ key: "won", type: "rollup", computed: { kind: "rollup", rollup: "deals_won_amount", format: "money", partial: true } });
    const full = field({ key: "won", type: "rollup", computed: { kind: "rollup", rollup: "deals_won_amount", format: "money", partial: false } });
    const unknown = field({ key: "won", type: "rollup", computed: { kind: "rollup", rollup: "deals_won_amount" } });
    const number = field({ key: "no", type: "autonumber", computed: { kind: "autonumber", prefix: "", start: 1 } });
    expect(computedListColumn(formula)).toBe("stored_formulas->total");
    expect(computedListColumn(full)).toBe("stored_rollups->won");
    expect(computedListColumn(partial)).toBeNull();
    // not judged yet counts as partial (the safe side)
    expect(computedListColumn(unknown)).toBeNull();
    expect(computedListColumn(number)).toBeNull();
    expect(computedListColumn(field({ key: "x;drop" }))).toBeNull();
    expect([formula, full, number].map(sortableField)).toEqual([true, true, true]);
    expect([partial, unknown].map(sortableField)).toEqual([false, false]);
    const columns = computedSortColumns([formula, partial, number]);
    expect(columns).toEqual({ total: "stored_formulas->total" });
    expect(sortColumn<"name">({ name: "full_name" }, "cf:total", columns)).toBe("stored_formulas->total");
    expect(sortColumn<"name">({ name: "full_name" }, "cf:no", columns)).toBe("custom_fields->no");
    expect(sortColumn<"name">({ name: "full_name" }, "name", columns)).toBe("full_name");
  });

  it("a partial roll-up says so on the card; a full one does not", () => {
    const partial = field({ key: "won", type: "rollup", computed: { kind: "rollup", rollup: "deals_count", format: "count", partial: true } });
    const full = field({ key: "won", type: "rollup", computed: { kind: "rollup", rollup: "deals_count", format: "count", partial: false } });
    expect(displayCustomFields([partial], { won: 3 })[0].note).toBe(ROLLUP_PARTIAL_NOTE);
    expect(displayCustomFields([full], { won: 3 })[0].note).toBeNull();
    expect(ROLLUP_PARTIAL_NOTE).toBe("לפי הרשומות שאתה רואה");
  });

  it("the numbering runs, as the screen shows them", () => {
    const runs = parseNumberingRuns([
      { field_id: "00000000-0000-0000-0000-000000000001", status: "running", total: 1200, done: 300, finished_at: null },
      { field_id: "00000000-0000-0000-0000-000000000002", status: "done", total: 5, done: 9, finished_at: "2026-11-29T10:00:00Z" },
      { field_id: "x", status: "done", total: 1, done: 1 },
      { field_id: "00000000-0000-0000-0000-000000000003", status: "lost", total: 1, done: 1 },
    ]);
    expect(runs.map((run) => run.status)).toEqual(["running", "done"]);
    expect(runs[1].done).toBe(5);
    expect(numberingText(runs[0])).toBe("ממספר רשומות קיימות: 300 מתוך 1,200.");
    expect(numberingText(runs[1])).toBe("הרשומות הקיימות מוספרו (5).");
    expect(numberingText({ ...runs[0], status: "queued", done: 0 })).toBe("ממתין למספור 1,200 רשומות קיימות.");
    expect(parseNumberingRuns(null)).toEqual([]);
    // review 6: a run that ended short says so, with the failures it counted
    expect(numberingText({ ...runs[0], status: "done", done: 1190, skipped: 4 })).toBe(
      "מוספרו 1,190 מתוך 1,200 רשומות קיימות. 4 לא מוספרו בגלל שגיאה. השאר נמחקו בינתיים או היו תפוסות בזמן המספור.",
    );
    expect(runs[0].skipped).toBe(0);
    expect(numberingText({ ...runs[0], status: "done", done: 1196, skipped: 4 })).toBe("מוספרו 1,196 מתוך 1,200 רשומות קיימות. 4 לא מוספרו בגלל שגיאה.");
  });

  it("the worker runs the two kinds through their one function each, and the payloads stay ids and codes", () => {
    const worker = readFileSync(join(root, "src/features/jobs/run-server.ts"), "utf8");
    expect(worker).toMatch(/rpc\("computed_refresh_run", \{ p_job: job\.id, p_lease: job\.lease \}\)/);
    expect(worker).toMatch(/rpc\("computed_number_run", \{ p_job: job\.id, p_lease: job\.lease \}\)/);
    const files = readdirSync(join(root, "supabase/migrations")).filter((f) => f.endsWith(".sql")).sort();
    const sql = readFileSync(join(root, "supabase/migrations", files.find((f) => f.endsWith("_computed_stored_values.sql"))!), "utf8");
    expect(sql).toMatch(/when p_kind = 'computed\.refresh' then[\s\S]*?bool_and\(k = 'object_type'\)/);
    expect(sql).toMatch(/when p_kind = 'computed\.number' then[\s\S]*?bool_and\(k = 'numbering_id'\)/);
    // the migration text rules (CLAUDE.md "Migrations")
    for (const line of sql.split("\n")) {
      expect(/^\s*drop\b/i.test(line), line).toBe(false);
      expect(/\bdelete\s+from\b/i.test(line), line).toBe(false);
      expect(line.includes("\\u"), line).toBe(false);
    }
  });
});

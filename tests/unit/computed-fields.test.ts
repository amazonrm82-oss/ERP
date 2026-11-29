import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  formulaFields,
  keysToLabels,
  labelsToKeys,
  parseComputedConfig,
  ROLLUPS,
  FORMULA_BUILTINS,
  FORMULA_INPUT_TYPES,
} from "@/features/computed-fields/config";
import { formatComputed } from "@/features/computed-fields/display";
import type { FieldDefinition } from "@/features/custom-fields/types";
import { copyCustomFields } from "@/features/deals/copy";
import {
  checkFormula,
  evaluateFormula,
  FORMULA_ERROR_TEXT,
  FORMULA_ERRORS,
  parseFormula,
  roundHalfAway,
  type FormulaValueType,
} from "@/features/computed-fields/formula";

import fixture from "./fixtures/computed-formulas.json";

type Case = {
  name: string;
  expression: string;
  types?: Record<string, FormulaValueType>;
  values?: Record<string, number | string>;
  today?: string;
  result?: number | null;
  error?: string;
};

function migration(): string {
  const dir = join(process.cwd(), "supabase/migrations");
  const file = readdirSync(dir).find((name) => name.endsWith("_computed_fields.sql"));
  expect(file).toBeDefined();
  return readFileSync(join(dir, file as string), "utf8");
}

/** The whole pipeline: parse, check, evaluate (rounded to 6 decimals, as the db test compares). */
function runCase(item: Case): { error: string } | { result: number | null } {
  const parsed = parseFormula(item.expression);
  if ("error" in parsed) return { error: parsed.error };
  const problem = checkFormula(parsed.ast, item.types ?? {});
  if (problem) return { error: problem };
  const value = evaluateFormula(parsed.ast, item.values ?? {}, item.today ?? "2026-01-01");
  return { result: value === null ? null : roundHalfAway(value, 6) };
}

describe("computed fields (FLD-12)", () => {
  it("the shared fixture", () => {
    for (const item of fixture as Case[]) {
      const expected = item.error !== undefined ? { error: item.error } : { result: item.result ?? null };
      expect(runCase(item), item.name).toEqual(expected);
    }
  });

  it("every error has a Hebrew text, and the SQL knows the same codes", () => {
    const sql = migration();
    for (const code of FORMULA_ERRORS) {
      expect(FORMULA_ERROR_TEXT[code]).toMatch(/[א-ת]/);
      // raised as 'formula:<code>', or answered as the code itself (too_long, result_type)
      expect(sql.includes(`'formula:${code}'`) || sql.includes(`'${code}'`), code).toBe(true);
    }
  });

  it("rounds half away from zero on the decimal form", () => {
    expect(roundHalfAway(1.005, 2)).toBe(1.01);
    expect(roundHalfAway(-1.005, 2)).toBe(-1.01);
    expect(roundHalfAway(2.675, 2)).toBe(2.68);
    expect(roundHalfAway(0.30000000000000004, 4)).toBe(0.3);
    expect(roundHalfAway(-0.4, 0)).toBe(0);
    // a number whose shortest form carries an exponent
    expect(roundHalfAway(1e15, 10)).toBe(1e15);
    expect(roundHalfAway(1.5e-7, 6)).toBe(0);
  });

  it("a duplicated deal neither copies nor reports a computed field (review low 6)", () => {
    const field = (key: string, type: FieldDefinition["type"]): FieldDefinition =>
      ({ id: key, key, label: key, type, options: [], isRequired: false, isActive: true, helpText: null }) as FieldDefinition;
    const copied = copyCustomFields({ num: 1042, total: 5, qty: 3 }, [field("num", "autonumber"), field("total", "formula"), field("qty", "number")]);
    expect(copied).toEqual({ values: { qty: 3 }, skipped: [] });
  });

  it("the roll-ups, the formula inputs and built-ins equal the migration", () => {
    const sql = migration();
    for (const [type, rollups] of Object.entries(ROLLUPS)) {
      const block = new RegExp(`when '${type}' then \\$r\\$([\\s\\S]*?)\\$r\\$::jsonb`).exec(sql)?.[1];
      expect(block, type).toBeDefined();
      expect(JSON.parse(block as string), type).toEqual(Object.fromEntries(rollups.map((r) => [r.key, r.format])));
    }
    for (const [type, builtins] of Object.entries(FORMULA_BUILTINS)) {
      const block = new RegExp(`when '${type}' then \\$b\\$([\\s\\S]*?)\\$b\\$::jsonb`).exec(sql)?.[1];
      expect(block, type).toBeDefined();
      expect(JSON.parse(block as string), type).toEqual(Object.fromEntries(builtins.map((b) => [b.key, b.type])));
    }
    const inputs = /-- formula-inputs\n([\s\S]*?)-- end formula-inputs/.exec(sql)?.[1] ?? "";
    const pairs = [...inputs.matchAll(/when '([a-z_]+)' then '([a-z]+)'/g)].map((m) => [m[1], m[2]]);
    expect(Object.fromEntries(pairs)).toEqual(FORMULA_INPUT_TYPES);
  });

  it("labels and keys", () => {
    const fields = formulaFields("deal", [
      { key: "f_price", label: "מחיר", type: "currency", isActive: true },
      { key: "f_qty", label: "כמות", type: "number", isActive: true },
      { key: "f_old", label: "ישן", type: "number", isActive: false },
      { key: "f_note", label: "הערה", type: "text", isActive: true },
    ]);
    expect(fields.map((f) => f.key)).toEqual(["builtin:created_on", "builtin:amount", "builtin:expected_close_date", "f_price", "f_qty"]);
    expect(labelsToKeys("{מחיר} * { כמות } + {builtin:amount}", fields)).toEqual({ text: "{f_price} * {f_qty} + {builtin:amount}" });
    expect(labelsToKeys("{הערה} + 1", fields)).toEqual({ unknown: "הערה" });
    expect(labelsToKeys("{ישן} + 1", fields)).toEqual({ unknown: "ישן" });
    const twice = [...fields, { key: "f_qty2", label: "כמות", type: "number" as const }];
    expect(labelsToKeys("{כמות}", twice)).toEqual({ twice: "כמות" });
    expect(keysToLabels("{f_price} * {f_qty} - {f_gone}", fields)).toBe("{מחיר} * {כמות} - {f_gone}");
  });

  it("reads the stored settings", () => {
    expect(parseComputedConfig({ kind: "formula", expression: "1", format: "currency", decimals: 2 })).toEqual({
      kind: "formula", expression: "1", format: "currency", decimals: 2,
    });
    expect(parseComputedConfig({ kind: "rollup", rollup: "deals_count" })).toEqual({ kind: "rollup", rollup: "deals_count" });
    expect(parseComputedConfig({ kind: "autonumber", prefix: "L-", start: 100 })).toEqual({ kind: "autonumber", prefix: "L-", start: 100 });
    expect(parseComputedConfig({ kind: "formula", expression: "1", format: "date", decimals: 0 })).toBeNull();
    expect(parseComputedConfig(null)).toBeNull();
  });

  it("formats the values", () => {
    expect(formatComputed({ kind: "formula", expression: "", format: "currency", decimals: 2 }, 123456)).toContain("1,234.56");
    expect(formatComputed({ kind: "formula", expression: "", format: "percent", decimals: 1 }, 17.5)).toBe("17.5%");
    expect(formatComputed({ kind: "formula", expression: "", format: "number", decimals: 0 }, 1234)).toBe("1,234");
    expect(formatComputed({ kind: "rollup", rollup: "deals_won_amount", format: "money" }, 5000)).toContain("50");
    expect(formatComputed({ kind: "rollup", rollup: "deals_count", format: "count" }, 3)).toBe("3");
    expect(formatComputed({ kind: "autonumber", prefix: "ל-", start: 1 }, 1042)).toBe("ל-1042");
    expect(formatComputed({ kind: "autonumber", prefix: "", start: 1 }, "x")).toBeNull();
    expect(formatComputed(null, 5)).toBeNull();
  });
});

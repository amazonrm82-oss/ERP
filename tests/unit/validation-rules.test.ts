import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { FieldDefinition } from "@/features/custom-fields/types";
import {
  blockingRule,
  buildPart,
  cleanMessage,
  conditionsHold,
  describeRule,
  opsForFieldType,
  ruleFieldChoices,
  ruleJudged,
  ruleReminder,
  ruleValuesFromForm,
  VALIDATION_BUILTIN_FIELDS,
  type RulePart,
  type RuleValues,
  type ValidationRule,
} from "@/features/validation-rules/rules";
import { dbErrorMessage } from "@/lib/errors";

import fixture from "./fixtures/validation-rules.json";

function migration(): string {
  const dir = join(process.cwd(), "supabase/migrations");
  const file = readdirSync(dir).find((name) => name.endsWith("_validation_rules.sql"));
  expect(file).toBeDefined();
  return readFileSync(join(dir, file as string), "utf8");
}

const field = (key: string, type: FieldDefinition["type"], extra: Partial<FieldDefinition> = {}): FieldDefinition =>
  ({ id: key, key, label: key, type, options: [], isRequired: false, isActive: true, helpText: null, ...extra }) as FieldDefinition;

const rule = (conditions: RulePart[], extra: Partial<ValidationRule> = {}): ValidationRule => ({
  id: "r1",
  objectType: "deal",
  conditions,
  message: "אי אפשר",
  isActive: true,
  ...extra,
});

describe("validation rules (FLD-11)", () => {
  it("the shared fixture: conditionsHold = app.validation_conditions_hold", () => {
    for (const item of fixture) {
      expect(conditionsHold(item.conditions as RulePart[], item.values as RuleValues), item.name).toBe(item.holds);
    }
  });

  it("the built-in catalog equals app.validation_builtin_fields", () => {
    const sql = migration();
    for (const [type, fields] of Object.entries(VALIDATION_BUILTIN_FIELDS)) {
      const block = new RegExp(`when '${type}' then \\$j\\$([\\s\\S]*?)\\$j\\$::jsonb`).exec(sql)?.[1];
      expect(block, type).toBeDefined();
      const stored = JSON.parse(block as string) as Record<string, { column: string; kind: string }>;
      expect(Object.fromEntries(fields.map((f) => [f.key, { column: f.column, kind: f.kind }])), type).toEqual(stored);
    }
  });

  it("ops per custom type follow the database's shape check", () => {
    expect(opsForFieldType("checkbox")).toEqual(["equals", "not_equals"]);
    expect(opsForFieldType("select")).toEqual(["equals", "not_equals", "in", "filled", "empty"]);
    expect(opsForFieldType("currency")).toEqual(["filled", "empty", "gt", "lt"]);
    expect(opsForFieldType("text")).toEqual(["filled", "empty"]);
    expect(opsForFieldType("rating")).toEqual(["equals", "not_equals", "in", "filled", "empty", "gt", "lt"]);
  });

  it("an update is refused only when it makes the rule hold", () => {
    const won = rule([
      { field: "builtin:stage", op: "equals", value: "won" },
      { field: "builtin:amount", op: "empty" },
    ]);
    expect(blockingRule([won], { "builtin:stage": "won", "builtin:amount": null }, null)).toBe(won);
    expect(blockingRule([won], { "builtin:stage": "won", "builtin:amount": null }, { "builtin:stage": "open", "builtin:amount": null })).toBe(won);
    // already broken before: a rename passes
    expect(blockingRule([won], { "builtin:stage": "won", "builtin:amount": null }, { "builtin:stage": "won", "builtin:amount": null })).toBeNull();
    expect(blockingRule([won], { "builtin:stage": "won", "builtin:amount": 100 }, null)).toBeNull();
  });

  it("a rule on a removed or hidden field is not judged, and says why", () => {
    const r = rule([{ field: "po", op: "empty" }]);
    expect(ruleJudged(r, [field("po", "text")])).toBe(true);
    expect(ruleJudged(r, [field("po", "text", { isActive: false })])).toBe(false);
    expect(ruleJudged(r, [])).toBe(false);
    expect(ruleReminder(r, [])).toContain("נמחק");
    expect(ruleJudged({ ...r, isActive: false }, [field("po", "text")])).toBe(false);
  });

  it("builds parts from the settings form", () => {
    const definitions = [field("level", "select", { options: ["א", "ב"] }), field("ok", "checkbox"), field("budget", "currency")];
    const choices = ruleFieldChoices("deal", definitions, { "builtin:stage": [{ value: "s1", label: "זכייה" }] });
    expect(buildPart(choices, definitions, { field: "builtin:stage", op: "equals", values: ["s1"], text: "" })).toEqual({ ok: true, part: { field: "builtin:stage", op: "equals", value: "s1" } });
    expect(buildPart(choices, definitions, { field: "builtin:amount", op: "gt", values: [], text: "1,500.5" })).toEqual({ ok: true, part: { field: "builtin:amount", op: "gt", value: 150050 } });
    expect(buildPart(choices, definitions, { field: "ok", op: "equals", values: ["false"], text: "" })).toEqual({ ok: true, part: { field: "ok", op: "equals", value: false } });
    expect(buildPart(choices, definitions, { field: "level", op: "in", values: ["א", "ב"], text: "" })).toEqual({ ok: true, part: { field: "level", op: "in", value: ["א", "ב"] } });
    expect(buildPart(choices, definitions, { field: "level", op: "equals", values: ["ג"], text: "" }).ok).toBe(false);
    expect(buildPart(choices, definitions, { field: "builtin:amount", op: "equals", values: [], text: "" }).ok).toBe(false);
    expect(buildPart(choices, definitions, { field: "nope", op: "filled", values: [], text: "" }).ok).toBe(false);
  });

  it("the message is one line, 1..200", () => {
    expect(cleanMessage("  חסר \n סכום  ")).toEqual({ ok: true, message: "חסר סכום" });
    expect(cleanMessage("   ").ok).toBe(false);
    expect(cleanMessage("א".repeat(201)).ok).toBe(false);
  });

  it("describes a rule", () => {
    const text = describeRule(
      rule([
        { field: "builtin:stage", op: "equals", value: "s1" },
        { field: "builtin:amount", op: "lt", value: 10000 },
      ]),
      "deal",
      [],
      { "builtin:stage": [{ value: "s1", label: "זכייה" }] },
    );
    expect(text).toContain('"שלב" שווה ל "זכייה"');
    expect(text).toContain("וגם");
    expect(text).toContain("100");
  });

  it("reads a form's values, and leaves a rule it cannot know to the database", () => {
    const form: Record<string, string[]> = { amount: ["1,200"], stage_id: ["s1"], cf_ok: ["on"] };
    const source = { get: (name: string) => form[name] ?? null, objectType: "deal" as const, types: { ok: "checkbox" as const, mins: "duration" as const }, stored: null };
    expect(ruleValuesFromForm(rule([{ field: "builtin:amount", op: "gt", value: 1 }, { field: "builtin:stage", op: "filled" }, { field: "ok", op: "equals", value: true }]), source)).toEqual({
      "builtin:amount": 120000,
      "builtin:stage": "s1",
      ok: true,
    });
    // no input and nothing stored: unknown
    expect(ruleValuesFromForm(rule([{ field: "builtin:owner", op: "empty" }]), source)).toBeNull();
    expect(ruleValuesFromForm(rule([{ field: "builtin:owner", op: "empty" }]), { ...source, stored: { "builtin:owner": null } })).toEqual({ "builtin:owner": null });
    form.cf_mins = ["1:30"];
    expect(ruleValuesFromForm(rule([{ field: "mins", op: "gt", value: 1 }]), source)).toBeNull();
  });

  it("the database's refusal shows the business's own message", () => {
    expect(dbErrorMessage({ code: "P0001", hint: "validation_rule:blocked", message: "validation rule 6a0a7e6e refused the save", details: "אי אפשר לסגור עסקה בלי סכום" })).toBe("אי אפשר לסגור עסקה בלי סכום");
    expect(dbErrorMessage({ code: "P0001", hint: "validation_rule:blocked", message: "" }, "x")).not.toBe("x");
    expect(dbErrorMessage({ code: "P0001", hint: "validation_rules:max", message: "" }, "x")).not.toBe("x");
    expect(dbErrorMessage({ code: "P0001", hint: "validation_rules:invalid", message: "" }, "x")).not.toBe("x");
  });
});

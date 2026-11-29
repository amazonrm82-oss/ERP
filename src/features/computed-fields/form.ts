import type { Json } from "@/lib/database.types";

import type { FieldObject, FieldType } from "@/features/custom-fields/types";

import {
  AUTONUMBER_PREFIX_MAX,
  AUTONUMBER_START_MAX,
  FORMULA_FORMATS,
  formulaFields,
  isComputedType,
  labelsToKeys,
  rollupOf,
  type FormulaFormat,
} from "./config";
import { checkFormula, FORMULA_ERROR_TEXT, parseFormula } from "./formula";

// FLD-12: a computed field's settings from the field form (inputs computed_*). Pure; the database checks the same again
// (app.field_definitions_computed_check).

type Definitions = ReadonlyArray<{ key: string; label: string; type: FieldType; isActive: boolean }>;
type Form = { get(name: string): FormDataEntryValue | null };

export type ComputedFromForm = { ok: true; computed: Json } | { ok: false; input: string; message: string };

function text(form: Form, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
}

/**
 * The settings to store for a computed type, or the problem with the input it belongs to. `startFixed`: an existing
 * running number keeps its first number whatever the form sends.
 */
export function computedFromForm(
  type: FieldType,
  objectType: FieldObject,
  form: Form,
  definitions: Definitions,
  startFixed?: number,
): ComputedFromForm | null {
  if (!isComputedType(type)) return null;
  if (type === "formula") {
    const fields = formulaFields(objectType, definitions);
    const written = text(form, "computed_expression");
    if (written === "") return { ok: false, input: "computed_expression", message: "יש לכתוב נוסחה." };
    const keyed = labelsToKeys(written, fields);
    if ("unknown" in keyed) {
      return { ok: false, input: "computed_expression", message: `אין שדה מספר, סכום או תאריך בשם "${keyed.unknown}".` };
    }
    if ("twice" in keyed) {
      return { ok: false, input: "computed_expression", message: `יש שני שדות בשם "${keyed.twice}". שנו את השם של אחד מהם.` };
    }
    const parsed = parseFormula(keyed.text);
    const problem = "error" in parsed ? parsed.error : checkFormula(parsed.ast, Object.fromEntries(fields.map((f) => [f.key, f.type])));
    if (problem) return { ok: false, input: "computed_expression", message: FORMULA_ERROR_TEXT[problem] };
    const format = text(form, "computed_format");
    const decimals = Number(text(form, "computed_decimals") || "0");
    if (!(FORMULA_FORMATS as readonly string[]).includes(format)) {
      return { ok: false, input: "computed_format", message: "יש לבחור איך להציג את התוצאה." };
    }
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 4) {
      return { ok: false, input: "computed_decimals", message: "ספרות אחרי הנקודה: מ-0 עד 4." };
    }
    return { ok: true, computed: { kind: "formula", expression: keyed.text, format: format as FormulaFormat, decimals } };
  }
  if (type === "rollup") {
    const rollup = text(form, "computed_rollup");
    if (!rollupOf(objectType, rollup)) return { ok: false, input: "computed_rollup", message: "יש לבחור מה לסכם." };
    return { ok: true, computed: { kind: "rollup", rollup } };
  }
  const prefix = text(form, "computed_prefix");
  if ([...prefix].length > AUTONUMBER_PREFIX_MAX || /[\p{Cc}]/u.test(prefix)) {
    return { ok: false, input: "computed_prefix", message: "הקידומת עד 10 תווים." };
  }
  const start = startFixed ?? Number(text(form, "computed_start") || "1");
  if (!Number.isInteger(start) || start < 1 || start > AUTONUMBER_START_MAX) {
    return { ok: false, input: "computed_start", message: "המספר הראשון הוא מספר שלם מ-1 עד 999,999,999." };
  }
  return { ok: true, computed: { kind: "autonumber", prefix, start } };
}

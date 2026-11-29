import type { Json } from "@/lib/database.types";

import type { BuiltinChoices } from "@/features/custom-fields/conditions";
import { inputName, type FieldDefinition, type FieldObject, type FieldType } from "@/features/custom-fields/types";

// FLD-11: validation rules. A rule of a record type holds when every one of its conditions holds (an AND of 1..5 parts in
// FLD-09's grammar: a custom field's key or "builtin:<name>", an op, a value). While a rule holds, a person's save is
// refused with the business's own message. The database judges every person's write (migration validation_rules,
// app.validation_rules_enforce); the record forms check the same rule before they submit (ValidationRulesCheck), so the
// person sees the message at once. Pure: used by the settings page, the forms and the unit test.

export const VALIDATION_RULES_MAX = 100;
export const VALIDATION_MESSAGE_MAX = 200;
export const VALIDATION_PARTS_MAX = 5;
export const VALIDATION_IN_MAX = 50;

export const VALIDATION_OPS = ["equals", "not_equals", "in", "filled", "empty", "gt", "lt"] as const;
export type ValidationOp = (typeof VALIDATION_OPS)[number];

export const VALIDATION_OP_LABELS: Record<ValidationOp, string> = {
  equals: "שווה ל",
  not_equals: "שונה מ",
  in: "אחד מ",
  filled: "מלא",
  empty: "ריק",
  gt: "גדול מ",
  lt: "קטן מ",
};

/** How a built-in field is judged: an id from a list, filled or empty only, or a number (agorot). */
export type BuiltinKind = "choice" | "presence" | "number";

export type ValidationBuiltinField = {
  key: string;
  label: string;
  // the record's column (app.validation_builtin_fields) and the record forms' input name
  column: string;
  input: string;
  kind: BuiltinKind;
};

const builtin = (key: string, label: string, column: string, kind: BuiltinKind, input = column): ValidationBuiltinField => ({
  key: `builtin:${key}`,
  label,
  column,
  input,
  kind,
});

/** The closed catalog of built-in fields a rule may read. = app.validation_builtin_fields (a unit test reads the migration). */
export const VALIDATION_BUILTIN_FIELDS: Record<FieldObject, ValidationBuiltinField[]> = {
  lead: [
    builtin("status", "סטטוס", "status_id", "choice"),
    builtin("source", "מקור", "source_id", "choice"),
    builtin("phone", "טלפון", "phone", "presence"),
    builtin("email", "אימייל", "email", "presence"),
    builtin("company_name", "שם החברה", "company_name", "presence"),
    builtin("owner", "אחראי", "owner_id", "presence"),
  ],
  contact: [
    builtin("type", "סוג איש קשר", "type_id", "choice"),
    builtin("phone", "טלפון", "phone", "presence"),
    builtin("email", "אימייל", "email", "presence"),
    builtin("company", "חברה", "company_id", "presence"),
    builtin("birth_date", "תאריך לידה", "birth_date", "presence"),
    builtin("owner", "אחראי", "owner_id", "presence"),
  ],
  company: [
    builtin("type", "סוג חברה", "type_id", "choice"),
    builtin("tax_id", "ח.פ. / מספר עוסק", "tax_id", "presence"),
    builtin("phone", "טלפון", "phone", "presence"),
    builtin("email", "אימייל", "email", "presence"),
    builtin("website", "אתר", "website", "presence"),
    builtin("owner", "אחראי", "owner_id", "presence"),
  ],
  deal: [
    builtin("pipeline", "תהליך מכירה", "pipeline_id", "choice"),
    builtin("stage", "שלב", "stage_id", "choice"),
    builtin("amount", "סכום", "amount_agorot", "number", "amount"),
    builtin("expected_close_date", "תאריך סגירה צפוי", "expected_close_date", "presence"),
    builtin("contact", "איש קשר", "contact_id", "presence"),
    builtin("company", "חברה", "company_id", "presence"),
    builtin("owner", "אחראי", "owner_id", "presence"),
  ],
};

const KIND_OPS: Record<BuiltinKind, ValidationOp[]> = {
  choice: ["equals", "not_equals", "in", "filled", "empty"],
  presence: ["filled", "empty"],
  number: ["filled", "empty", "gt", "lt"],
};

/** The ops a custom field's type takes (= app.validation_rules_shape). */
export function opsForFieldType(type: FieldType): ValidationOp[] {
  const ops: ValidationOp[] = [];
  // FLD-12: a computed field is never judged (validation_rules_computed refuses it)
  if (type === "formula" || type === "rollup" || type === "autonumber") return ops;
  if (["select", "multi_select", "checkbox", "rating", "status"].includes(type)) ops.push("equals", "not_equals");
  if (["select", "multi_select", "rating", "status"].includes(type)) ops.push("in");
  if (type !== "checkbox") ops.push("filled", "empty");
  if (["number", "currency", "rating", "duration"].includes(type)) ops.push("gt", "lt");
  return ops;
}

export function builtinField(objectType: FieldObject, key: string): ValidationBuiltinField | null {
  return VALIDATION_BUILTIN_FIELDS[objectType].find((field) => field.key === key) ?? null;
}

export function opsForBuiltin(field: ValidationBuiltinField): ValidationOp[] {
  return KIND_OPS[field.kind];
}

export type RulePart = { field: string; op: ValidationOp; value?: Json };

export type ValidationRule = {
  id: string;
  objectType: FieldObject;
  conditions: RulePart[];
  message: string;
  isActive: boolean;
};

/** Reads a stored conditions list; anything malformed is null (the rule is then not judged by the app). */
export function parseConditions(raw: Json | null | undefined): RulePart[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > VALIDATION_PARTS_MAX) return null;
  const parts: RulePart[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const { field, op, value } = item as Record<string, Json | undefined>;
    if (typeof field !== "string" || field === "") return null;
    if (typeof op !== "string" || !(VALIDATION_OPS as readonly string[]).includes(op)) return null;
    parts.push(value === undefined ? { field, op: op as ValidationOp } : { field, op: op as ValidationOp, value });
  }
  return parts;
}

/** Values a rule reads: custom values by key, built-in ones by "builtin:<name>". */
export type RuleValues = Record<string, Json | undefined>;

// white space as PostgreSQL's [[:space:]] (app.validation_part_holds), not JavaScript's wider \s
const BLANK = /^[ \t\n\r\f\v]*$/;

function isEmpty(value: Json | undefined): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === "string") return BLANK.test(value);
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

function same(a: Json | undefined, b: Json | undefined): boolean {
  if (a === null || a === undefined || b === null || b === undefined) return false;
  if (typeof a === "object" || typeof b === "object") return JSON.stringify(a) === JSON.stringify(b);
  return a === b;
}

/** One part. = app.validation_part_holds (both run tests/unit/fixtures/validation-rules.json). */
export function partHolds(part: RulePart, values: RuleValues): boolean {
  const current = values[part.field];
  switch (part.op) {
    case "filled":
      return !isEmpty(current);
    case "empty":
      return isEmpty(current);
    case "equals":
    case "not_equals": {
      if (part.value === undefined) return false;
      let equal = Array.isArray(current) ? current.some((item) => same(item, part.value)) : same(current, part.value);
      // an unticked checkbox equals false
      equal = equal || (part.value === false && (current === undefined || current === null));
      return part.op === "equals" ? equal : !equal;
    }
    case "in": {
      if (!Array.isArray(part.value)) return false;
      const targets = part.value;
      if (Array.isArray(current)) return current.some((item) => targets.some((target) => same(item, target)));
      return targets.some((target) => same(current, target));
    }
    case "gt":
    case "lt": {
      if (typeof current !== "number" || typeof part.value !== "number") return false;
      return part.op === "gt" ? current > part.value : current < part.value;
    }
  }
}

/** Every part holds; an empty list never holds. = app.validation_conditions_hold. */
export function conditionsHold(parts: RulePart[], values: RuleValues): boolean {
  return parts.length > 0 && parts.every((part) => partHolds(part, values));
}

/**
 * Whether the database judges the rule now: active, well formed, and every custom field it reads exists and is active
 * (the rule of app.validation_rules_for_write). `definitions`: every field of the type, hidden ones included.
 */
export function ruleJudged(rule: ValidationRule, definitions: FieldDefinition[]): boolean {
  return (
    rule.isActive &&
    rule.conditions.length > 0 &&
    rule.conditions.every((part) => part.field.startsWith("builtin:") || definitions.some((field) => field.key === part.field && field.isActive))
  );
}

/** Why a saved rule is not judged now, or null. */
export function ruleReminder(rule: ValidationRule, definitions: FieldDefinition[]): string | null {
  for (const part of rule.conditions) {
    if (part.field.startsWith("builtin:")) continue;
    const field = definitions.find((item) => item.key === part.field);
    if (!field) return "שדה שהכלל בודק נמחק, ולכן הכלל לא נבדק. מחקו את הכלל או צרו אותו מחדש.";
    if (!field.isActive) return `השדה "${field.label}" שהכלל בודק מוסתר, ולכן הכלל לא נבדק עד שיוצג שוב.`;
  }
  return null;
}

/**
 * The first rule (in the given order) a save breaks: it holds for the values after the save and, on an update, did not
 * hold before (a rule added later never freezes a record that already breaks it). `before` null = a new record.
 */
export function blockingRule(rules: ValidationRule[], after: RuleValues, before: RuleValues | null): ValidationRule | null {
  return rules.find((rule) => conditionsHold(rule.conditions, after) && (before === null || !conditionsHold(rule.conditions, before))) ?? null;
}

/** The hint the database raises when a rule refuses a save (the rule's message is in the error's detail). */
export const VALIDATION_HINT = "validation_rule:blocked";

// ---------------------------------------------------------------------------
// The settings form
// ---------------------------------------------------------------------------

export type FieldChoice = {
  key: string;
  label: string;
  ops: ValidationOp[];
  // the value the op takes: a pick from a list, a number (money in shekels, or a plain number), or nothing
  options: Array<{ value: string; label: string }>;
  value: "option" | "money" | "number" | "none";
};

/** The fields a rule may read on this record type: the built-in catalog, then the active custom fields that take an op. */
export function ruleFieldChoices(objectType: FieldObject, definitions: FieldDefinition[], builtins: BuiltinChoices): FieldChoice[] {
  const choices: FieldChoice[] = VALIDATION_BUILTIN_FIELDS[objectType].map((field) => ({
    key: field.key,
    label: field.label,
    ops: opsForBuiltin(field),
    options: builtins[field.key] ?? [],
    value: field.kind === "choice" ? "option" : field.kind === "number" ? "money" : "none",
  }));
  for (const field of definitions) {
    if (!field.isActive) continue;
    const ops = opsForFieldType(field.type);
    if (ops.length === 0) continue;
    const options =
      field.type === "select" || field.type === "multi_select" || field.type === "status"
        ? field.options.map((option) => ({ value: option, label: option }))
        : field.type === "checkbox"
          ? [
              { value: "true", label: "מסומן" },
              { value: "false", label: "לא מסומן" },
            ]
          : field.type === "rating"
            ? [1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: `${n} מתוך 5` }))
            : [];
    const value = options.length > 0 ? "option" : field.type === "currency" ? "money" : field.type === "number" || field.type === "duration" ? "number" : "none";
    choices.push({ key: field.key, label: field.label, ops, options, value });
  }
  return choices;
}

/** What one condition row of the settings form sends. */
export type PartInput = { field: string; op: string; values: string[]; text: string };

function optionValue(choice: FieldChoice, definitions: FieldDefinition[], raw: string): Json {
  const field = definitions.find((item) => item.key === choice.key);
  if (field?.type === "checkbox") return raw === "true";
  if (field?.type === "rating") return Number(raw);
  return raw;
}

function parseNumber(choice: FieldChoice, text: string): number | null {
  const cleaned = text.replace(/[₪,\s]/g, "");
  if (!/^-?\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const number = Number(cleaned);
  if (!Number.isFinite(number)) return null;
  // money: shekels -> agorot (amounts are stored in agorot)
  return choice.value === "money" ? Math.round(number * 100) : number;
}

/** One condition row as a part, or the Hebrew reason it cannot be saved. */
export function buildPart(
  choices: FieldChoice[],
  definitions: FieldDefinition[],
  input: PartInput,
): { ok: true; part: RulePart } | { ok: false; message: string } {
  const choice = choices.find((item) => item.key === input.field);
  if (!choice) return { ok: false, message: "יש לבחור שדה מהרשימה." };
  if (!(choice.ops as string[]).includes(input.op)) return { ok: false, message: "יש לבחור תנאי שמתאים לשדה." };
  const op = input.op as ValidationOp;
  if (op === "filled" || op === "empty") return { ok: true, part: { field: choice.key, op } };
  if (op === "gt" || op === "lt") {
    const number = parseNumber(choice, input.text);
    if (number === null) return { ok: false, message: choice.value === "money" ? "יש להזין סכום בשקלים." : "יש להזין מספר." };
    return { ok: true, part: { field: choice.key, op, value: number } };
  }
  const allowed = new Set(choice.options.map((option) => option.value));
  const picked = [...new Set(input.values.filter((value) => allowed.has(value)))];
  if (picked.length === 0 || picked.length !== new Set(input.values).size) return { ok: false, message: "יש לבחור ערך מהרשימה." };
  if (op === "in") {
    if (picked.length > VALIDATION_IN_MAX) return { ok: false, message: `אפשר לבחור עד ${VALIDATION_IN_MAX} ערכים.` };
    return { ok: true, part: { field: choice.key, op, value: picked.map((value) => optionValue(choice, definitions, value)) } };
  }
  if (picked.length !== 1) return { ok: false, message: "יש לבחור ערך אחד." };
  return { ok: true, part: { field: choice.key, op, value: optionValue(choice, definitions, picked[0]) } };
}

/** The business's message: one line, 1..200 characters. */
export function cleanMessage(text: string): { ok: true; message: string } | { ok: false; message: string } {
  const message = text.replace(/\s+/g, " ").trim();
  if (message === "") return { ok: false, message: "יש לכתוב את ההודעה שתופיע למי שמנסה לשמור." };
  if (message.length > VALIDATION_MESSAGE_MAX) return { ok: false, message: `ההודעה ארוכה מדי: עד ${VALIDATION_MESSAGE_MAX} תווים.` };
  return { ok: true, message };
}

function moneyText(agorot: number): string {
  return `${(agorot / 100).toLocaleString("he-IL", { maximumFractionDigits: 2 })} ₪`;
}

/** "כאשר "שלב" שווה ל "נסגר בהצלחה" וגם "סכום" ריק" — for the settings list. */
export function describeRule(rule: ValidationRule, objectType: FieldObject, definitions: FieldDefinition[], builtins: BuiltinChoices): string {
  const parts = rule.conditions.map((part) => {
    const builtinMeta = builtinField(objectType, part.field);
    const field = builtinMeta ? null : definitions.find((item) => item.key === part.field);
    const label = builtinMeta?.label ?? field?.label ?? "שדה שנמחק";
    const op = VALIDATION_OP_LABELS[part.op];
    if (part.op === "filled" || part.op === "empty") return `"${label}" ${op}`;
    if (part.op === "gt" || part.op === "lt") {
      const money = builtinMeta?.kind === "number" || field?.type === "currency";
      return `"${label}" ${op} ${typeof part.value === "number" ? (money ? moneyText(part.value) : String(part.value)) : "?"}`;
    }
    const options = builtinMeta ? (builtins[part.field] ?? []) : [];
    const values = Array.isArray(part.value) ? part.value : [part.value];
    const names = values.map((value) => {
      if (typeof value === "boolean") return value ? "מסומן" : "לא מסומן";
      const text = String(value);
      return builtinMeta ? (options.find((option) => option.value === text)?.label ?? "ערך שהוסר") : text;
    });
    return `"${label}" ${op} ${names.map((name) => `"${name}"`).join(", ")}`;
  });
  return `כאשר ${parts.join(" וגם ")}`;
}

// ---------------------------------------------------------------------------
// The record forms (browser): values read from a form
// ---------------------------------------------------------------------------

/** The type of each custom field a rule reads, sent to the form with the rules. */
export type RuleFieldTypes = Record<string, FieldType>;

const UNKNOWN = Symbol("unknown");
type Read = Json | typeof UNKNOWN;

function parseFormNumber(text: string): number | null {
  const cleaned = text.replace(/,/g, "").trim();
  if (cleaned === "") return null;
  const number = Number(cleaned);
  return Number.isFinite(number) ? number : null;
}

function parseFormMoney(text: string): Read {
  const cleaned = text.replace(/[₪,\s]/g, "");
  if (cleaned === "") return null;
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return UNKNOWN;
  const [whole, fraction = ""] = cleaned.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

function customFromRaw(type: FieldType, raw: string[]): Read {
  const first = (raw[0] ?? "").trim();
  switch (type) {
    case "checkbox":
      return raw.some((value) => value === "on" || value === "true");
    case "multi_select":
      return raw.map((value) => value.trim()).filter(Boolean);
    case "rating":
    case "number": {
      if (first === "") return null;
      const n = parseFormNumber(first);
      return n === null ? UNKNOWN : n;
    }
    case "currency":
      return parseFormMoney(first);
    // a typed duration ("1:30") is parsed by the server; the form leaves it to the database
    case "duration":
      return first === "" ? null : UNKNOWN;
    default:
      return first === "" ? null : first;
  }
}

/** What a form shows right now; `stored`: what the record holds for fields the form has no input for (edit forms). */
export type FormSource = {
  get: (name: string) => string[] | null;
  objectType: FieldObject;
  types: RuleFieldTypes;
  stored: RuleValues | null;
};

/**
 * The values the rule reads from a form, or null when a field it reads cannot be known in the browser (no input and
 * nothing stored, a typed duration): the form then leaves that rule to the database.
 */
export function ruleValuesFromForm(rule: ValidationRule, source: FormSource): RuleValues | null {
  const values: RuleValues = {};
  for (const part of rule.conditions) {
    if (part.field in values) continue;
    const meta = builtinField(source.objectType, part.field);
    let read: Read = UNKNOWN;
    if (meta) {
      const raw = source.get(meta.input);
      if (raw !== null) {
        const text = (raw[0] ?? "").trim();
        // a built-in number of 0 is empty (app.validation_values: a deal's amount 0 = no amount)
        read = meta.kind === "number" ? (() => {
          const money = parseFormMoney(text);
          return money === 0 ? null : money;
        })() : text === "" ? null : text;
      } else if (source.stored && part.field in source.stored) {
        read = source.stored[part.field] ?? null;
      }
    } else {
      const type = source.types[part.field];
      const raw = type ? source.get(inputName(part.field)) : null;
      if (type && raw !== null) read = customFromRaw(type, raw);
      else if (source.stored && part.field in source.stored) read = source.stored[part.field] ?? null;
    }
    if (read === UNKNOWN) return null;
    values[part.field] = read;
  }
  return values;
}

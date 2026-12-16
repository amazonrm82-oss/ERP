// AUT-05: the rule that judges an automation's conditions, mirrored from app.automation_condition_tree (migration
// automation_conditions). Both run the cases of tests/unit/fixtures/automation-conditions.json; keep them in step.
//
// conditions: an array whose items all must hold. An item is a leaf {field, op, value?, on?} judged on records[on ?? "self"],
// an "or" group {any: [item, ...]} (2..10 items, no group inside), {kind: "hours", value: "in" | "out"} or
// {kind: "weekday", days: [0..6]} or, owner (727) ג, {kind: "answered", value: true | false} (ctx.answered: whether a
// person answered the lead, computed by the engine only for a lead); owner (734) ב, with on: "lead" on a task rule
// (ctx.answered_lead: the task's live linked lead). AUT-15 (owner 721): a leaf on a custom field {field: "cf:<key>", op,
// value?, on?}, judged with ctx.cf[on ?? "self"][key] = {type} (the field as it is now, worked out by the engine; none =
// the field is inactive or gone, and the leaf does not hold). Anything else does not hold.

import { CF_CONDITION_KINDS, CF_CONDITION_OPS, type CfOp } from "./cf-conditions";

export type ConditionRecords = Partial<Record<"self" | "contact" | "company" | "deal" | "lead", Record<string, unknown> | null>>;
export type CfDefinitions = Partial<Record<"self" | "contact" | "company" | "deal" | "lead", Record<string, { type: string }>>>;
export type ConditionContext = { in_hours?: boolean; weekday?: number; answered?: boolean; answered_lead?: boolean; cf?: CfDefinitions };

export const LINKS = ["contact", "company", "deal", "lead"] as const;
export type ConditionLink = (typeof LINKS)[number];

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The text PostgreSQL's `#>> '{}'` / `->>` gives for a JSON value (strings bare, everything else as JSON text).
 * One difference cannot be mirrored: PostgreSQL keeps a number's written form ("1.0", "10.50"), while JSON.parse here
 * makes it 1 / 10.5. It cannot reach the engine from the builder: a person may save only text values
 * (app.automation_condition_item_ok), and the fields the builder's conditions read are ids, tags, task types and
 * amount_agorot (bigint, never written with a fraction). The fixture holds the text cases that do occur.
 */
function jsonText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return `[${value.map((v) => (typeof v === "string" ? JSON.stringify(v) : (jsonText(v) ?? "null"))).join(", ")}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .map(([k, v]) => `${JSON.stringify(k)}: ${typeof v === "string" ? JSON.stringify(v) : (jsonText(v) ?? "null")}`)
    .join(", ")}}`;
}

const NUMBER = /^-?[0-9.]+$/;

/** A number comparison raises in the database when a side passes the pattern but is no number ("1.2.3"); so does this. */
function numeric(text: string): number {
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(text)) throw new Error("invalid input syntax for type numeric");
  return Number(text);
}

/** One leaf on one record (app.automation_condition_leaf). */
export function conditionLeafMatch(record: Record<string, unknown> | null | undefined, cond: Record<string, unknown>): boolean {
  const field = cond.field;
  if (!isObject(record) || typeof field !== "string" || !/^[a-z_]{1,40}$/.test(field)) return false;
  const actual = record[field];
  const text = jsonText(actual);
  const value = cond.value === undefined ? null : jsonText(cond.value);
  const empty = text === null || text === "" || text === "[]";
  switch (cond.op) {
    case "eq":
      return text === value;
    case "neq":
      return text !== value;
    case "empty":
      return empty;
    case "not_empty":
      return !empty;
    case "gte":
    case "lte":
      if (text === null || value === null || !NUMBER.test(text) || !NUMBER.test(value)) return false;
      return cond.op === "gte" ? numeric(text) >= numeric(value) : numeric(text) <= numeric(value);
    case "has_tag":
      return Array.isArray(actual) && typeof value === "string" && actual.some((v) => v === value);
    default:
      return false;
  }
}

/** ASCII capitals folded only (= app.automation_cf_fold), so "contains" agrees with the database exactly. */
const fold = (text: string) => text.replace(/[A-Z]/g, (c) => c.toLowerCase());
const DAY = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const CF_NUMBER = /^-?[0-9]+(\.[0-9]+)?$/;

/** One custom field leaf on one record, given the field's definition as it is now (app.automation_cf_leaf). */
export function cfLeafMatch(record: Record<string, unknown> | null | undefined, cond: Record<string, unknown>, def: unknown): boolean {
  if (!isObject(record) || !isObject(def) || typeof cond.field !== "string" || !/^cf:[a-z][a-z0-9_]{0,39}$/.test(cond.field)) return false;
  const kind = typeof def.type === "string" ? CF_CONDITION_KINDS[def.type] : undefined;
  const op = cond.op;
  if (!kind || typeof op !== "string" || !(CF_CONDITION_OPS[kind] as readonly string[]).includes(op)) return false;
  if ("value" in cond && cond.value !== null && cond.value !== undefined && typeof cond.value !== "string") return false;
  const value = typeof cond.value === "string" ? cond.value : null;
  const fields = record.custom_fields;
  const raw = isObject(fields) ? fields[cond.field.slice(3)] : undefined;
  const actual = raw === undefined || raw === null ? null : raw;
  const empty = actual === null || actual === "" || (Array.isArray(actual) && actual.length === 0);
  switch (op as CfOp) {
    case "empty":
      return empty;
    case "not_empty":
      return !empty;
    case "is_true":
      return actual === true;
    case "is_false":
      return actual === null || actual === false;
  }
  if (kind === "choice" || kind === "text") {
    if (op === "neq" && empty) return value !== null && value !== "";
    if (value === null || typeof actual !== "string") return false;
    if (op === "eq") return actual === value;
    if (op === "neq") return actual !== value;
    if (op === "contains") return value !== "" && fold(actual).includes(fold(value));
    return false;
  }
  if (kind === "multi") {
    if (value === null || value === "" || (actual !== null && !Array.isArray(actual))) return false;
    const has = Array.isArray(actual) && actual.some((v) => v === value);
    if (op === "contains") return has;
    if (op === "not_contains") return !has;
    return false;
  }
  if (kind === "number") {
    if (value === null || !CF_NUMBER.test(value)) return false;
    if (op === "neq" && empty) return true;
    if (typeof actual !== "number") return false;
    const want = Number(value);
    switch (op) {
      case "eq":
        return actual === want;
      case "neq":
        return actual !== want;
      case "gt":
        return actual > want;
      case "gte":
        return actual >= want;
      case "lt":
        return actual < want;
      case "lte":
        return actual <= want;
    }
    return false;
  }
  if (kind === "date") {
    if (value === null || !DAY.test(value) || typeof actual !== "string" || !DAY.test(actual)) return false;
    if (op === "eq") return actual === value;
    if (op === "lt") return actual < value;
    if (op === "gt") return actual > value;
  }
  return false;
}

/** One item (app.automation_condition_item). */
export function conditionItemMatch(item: unknown, records: ConditionRecords, ctx: ConditionContext, group = true): boolean {
  if (!isObject(item)) return false;
  if ("any" in item) {
    const any = item.any;
    if (!group || !Array.isArray(any) || any.length < 2 || any.length > 10) return false;
    return any.some((sub) => conditionItemMatch(sub, records, ctx, false));
  }
  if ("kind" in item) {
    if (item.kind === "hours") {
      return typeof ctx.in_hours === "boolean" && (item.value === "in" || item.value === "out") && ctx.in_hours === (item.value === "in");
    }
    if (item.kind === "weekday") {
      return Array.isArray(item.days) && typeof ctx.weekday === "number" && item.days.some((d) => typeof d === "number" && d === ctx.weekday);
    }
    if (item.kind === "answered") {
      // owner (734) ב: on "lead" (a task rule) reads the linked lead's answer; any other "on" never holds
      const answer = item.on === undefined || item.on === null ? ctx.answered : item.on === "lead" ? ctx.answered_lead : undefined;
      return typeof answer === "boolean" && typeof item.value === "boolean" && answer === item.value;
    }
    return false;
  }
  const on = item.on === undefined || item.on === null ? "self" : item.on;
  if (on !== "self" && !LINKS.includes(on as ConditionLink)) return false;
  if (typeof item.field === "string" && item.field.startsWith("cf:")) {
    const defs = ctx.cf?.[on as keyof CfDefinitions];
    return cfLeafMatch(records[on as keyof ConditionRecords], item, isObject(defs) ? defs[item.field.slice(3)] : undefined);
  }
  return conditionLeafMatch(records[on as keyof ConditionRecords], item);
}

/** The whole list (app.automation_condition_tree): every item holds; no list = no conditions. */
export function conditionTreeMatch(conditions: unknown, records: ConditionRecords, ctx: ConditionContext): boolean {
  if (conditions === null || conditions === undefined) return true;
  if (!Array.isArray(conditions)) return false;
  return conditions.every((item) => conditionItemMatch(item, records, ctx, true));
}

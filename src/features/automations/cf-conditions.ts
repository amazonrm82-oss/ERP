// AUT-15 (owner's answer 721): automation conditions on custom fields. ONE closed list of the operators each field type
// takes, mirrored by app.automation_cf_kind / app.automation_cf_ops (migration automation_custom_field_conditions;
// database test 487 compares them). The engine's rule of one leaf is cfLeafMatch() in condition-match.ts.
// Stored leaf: {field: "cf:<key>", op, value?, on?}. Lead's choices (DECISIONS.md): a date compares whole days, a date
// and time only "filled / empty", a checkbox never set counts as "no"; user, rich text, record link, file and the
// computed types are never tested.

import { isCalendarDate } from "@/lib/calendar-date";

import type { FieldDefinition } from "@/features/custom-fields/types";

export const CF_PREFIX = "cf:";

export type CfKind = "choice" | "multi" | "text" | "number" | "date" | "stamp" | "check";
export type CfOp = "eq" | "neq" | "contains" | "not_contains" | "gt" | "gte" | "lt" | "lte" | "empty" | "not_empty" | "is_true" | "is_false";

/** The kind of each custom field type a condition may test (= app.automation_cf_kind); a type not listed is never tested. */
export const CF_CONDITION_KINDS: Readonly<Record<string, CfKind>> = {
  select: "choice",
  status: "choice",
  multi_select: "multi",
  text: "text",
  long_text: "text",
  email: "text",
  phone: "text",
  url: "text",
  il_id: "text",
  il_company_id: "text",
  address: "text",
  number: "number",
  currency: "number",
  percent: "number",
  rating: "number",
  duration: "number",
  date: "date",
  datetime: "stamp",
  checkbox: "check",
};

/** The operators of each kind, in the builder's order (= app.automation_cf_ops). */
export const CF_CONDITION_OPS: Readonly<Record<CfKind, readonly CfOp[]>> = {
  choice: ["eq", "neq", "empty", "not_empty"],
  multi: ["contains", "not_contains", "empty", "not_empty"],
  text: ["eq", "neq", "contains", "empty", "not_empty"],
  number: ["eq", "neq", "gt", "gte", "lt", "lte", "empty", "not_empty"],
  date: ["eq", "lt", "gt", "empty", "not_empty"],
  stamp: ["empty", "not_empty"],
  check: ["is_true", "is_false"],
};

/** Every operator a cf leaf may carry (= app.automation_condition_item_ok's list). */
export const CF_ALL_OPS: readonly CfOp[] = ["eq", "neq", "contains", "not_contains", "gt", "gte", "lt", "lte", "empty", "not_empty", "is_true", "is_false"];

/** Operators that take no value. */
export const CF_NO_VALUE_OPS: readonly CfOp[] = ["empty", "not_empty", "is_true", "is_false"];

const OP_LABELS: Record<CfOp, string> = {
  eq: "הוא",
  neq: "אינו",
  contains: "מכיל",
  not_contains: "לא מכיל",
  gt: "גדול מ-",
  gte: "לפחות",
  lt: "קטן מ-",
  lte: "לכל היותר",
  empty: "ריק",
  not_empty: "מלא",
  is_true: "מסומן",
  is_false: "לא מסומן",
};
const DATE_LABELS: Partial<Record<CfOp, string>> = { eq: "בתאריך", lt: "לפני", gt: "אחרי" };

export function cfOpLabel(kind: CfKind, op: CfOp): string {
  return (kind === "date" ? DATE_LABELS[op] : undefined) ?? OP_LABELS[op];
}

export const cfKind = (type: string | null | undefined): CfKind | null => (type ? (CF_CONDITION_KINDS[type] ?? null) : null);

export const isCfKey = (key: string): boolean => /^cf:[a-z][a-z0-9_]{0,39}$/.test(key);
export const cfFieldKey = (key: string): string => key.slice(CF_PREFIX.length);
export const isCfOp = (op: unknown): op is CfOp => typeof op === "string" && (CF_ALL_OPS as readonly string[]).includes(op);

/** The custom fields of a record type a condition may test, with the operators each takes. */
export function cfConditionFields(fields: FieldDefinition[] | undefined): Array<{ field: FieldDefinition; kind: CfKind; ops: readonly CfOp[] }> {
  return (fields ?? []).flatMap((field) => {
    const kind = cfKind(field.type);
    return kind && field.isActive ? [{ field, kind, ops: CF_CONDITION_OPS[kind] }] : [];
  });
}

/**
 * Owner (795) ג: a condition on a field marked sensitive (PRK-01) is added or changed only by an owner or an admin
 * (app.automation_cf_sensitive_problem, hint automation:sensitive_condition); a condition the rule already holds stays.
 */
export const isSensitiveField = (field: Pick<FieldDefinition, "privacyClass">): boolean => field.privacyClass === "sensitive";

export const SENSITIVE_CONDITION_MESSAGE = "רק בעלים ומנהלי מערכת יכולים להוסיף או לשנות תנאי על שדה רגיש.";

const NUMBER = /^-?[0-9]+(\.[0-9]+)?$/;

/**
 * Whether a stored value fits a field's condition (= app.automation_cf_value_ok), or what is wrong, in Hebrew.
 * The value is as stored (an amount in agorot).
 */
export function cfValueProblem(kind: CfKind, op: CfOp, value: string | undefined, options: readonly string[]): string | null {
  if (CF_NO_VALUE_OPS.includes(op)) return value === undefined || value === "" ? null : "בתנאי הזה אין ערך.";
  if (value === undefined || value === "") return "יש להשלים את הערך בתנאי.";
  switch (kind) {
    case "choice":
    case "multi":
      return options.includes(value) ? null : "האפשרות שנבחרה בתנאי כבר לא קיימת בשדה.";
    case "text":
      return value.length <= 200 ? null : "הערך בתנאי ארוך מדי.";
    case "number":
      return NUMBER.test(value) && value.length <= 20 ? null : "יש להזין מספר בתנאי.";
    case "date":
      return /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) && isCalendarDate(value) ? null : "יש לבחור תאריך תקין בתנאי.";
    default:
      return "בתנאי הזה אין ערך.";
  }
}

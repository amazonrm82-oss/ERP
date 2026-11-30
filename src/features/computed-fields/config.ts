import type { Json } from "@/lib/database.types";

import type { FieldObject, FieldType } from "@/features/custom-fields/types";

import type { FormulaValueType } from "./formula";

// FLD-12: computed custom fields. Three types, each with its settings in field_definitions.computed (checked by the
// database, app.field_definitions_computed_check):
// * formula {kind, expression, format number|currency|percent, decimals 0..4}: worked out when read from the record's own
//   fields (public.computed_field_values, what cards and cells show). Owner (542) ב: also stored in the background
//   (public.stored_formula_values, the computed.refresh job), so lists sort and filter by `stored_formulas->key`; a value
//   that waits for its refresh sorts as empty and matches no filter.
// * rollup {kind, rollup}: one of a closed list of sums and counts of linked records (ROLLUPS = app.computed_rollups),
//   worked out when read UNDER THE READER'S RLS: a person sees the total of the linked records they may read, never of
//   others. Owner (543) ב: a reader who sees every record of the business (owner, admin, visibility "everyone") also sorts
//   and filters by the stored business-wide figure (`stored_rollups->key`); anyone else reads "לפי הרשומות שאתה רואה".
// * autonumber {kind, prefix, start}: a running number per business and field, given by the database to every record
//   created after the field (trigger *_custom_fields_computed); never changed by anyone afterwards. Owner (540) ב: when the
//   business's owner or an admin creates the field ((547) ב), the records that already exist are numbered once in the background, by created_at.

export const COMPUTED_TYPES = ["formula", "rollup", "autonumber"] as const satisfies readonly FieldType[];
export type ComputedType = (typeof COMPUTED_TYPES)[number];

export function isComputedType(type: string): type is ComputedType {
  return (COMPUTED_TYPES as readonly string[]).includes(type);
}

/** The fields a person fills in (imports, conversion maps, important fields): every type but the computed ones. */
export function withoutComputed<F extends { type: string }>(fields: F[]): F[] {
  return fields.filter((field) => !isComputedType(field.type));
}

export const FORMULA_FORMATS = ["number", "currency", "percent"] as const;
export type FormulaFormat = (typeof FORMULA_FORMATS)[number];
export const FORMULA_FORMAT_LABELS: Record<FormulaFormat, string> = { number: "מספר", currency: "סכום בשקלים", percent: "אחוז" };

export type ComputedConfig =
  | { kind: "formula"; expression: string; format: FormulaFormat; decimals: number }
  // format: filled in from ROLLUPS when the definitions are read (queries.ts); partial (owner (543) ב): the reader does not
  // see every record of the business, so the roll-up counts only what they read ("לפי הרשומות שאתה רואה") and is not sortable
  | { kind: "rollup"; rollup: string; format?: RollupFormat; partial?: boolean }
  | { kind: "autonumber"; prefix: string; start: number };

export const AUTONUMBER_PREFIX_MAX = 10;
export const AUTONUMBER_START_MAX = 999_999_999;
export const COMPUTED_FIELDS_MAX = 20;

/** The stored settings, or null when they are missing or malformed. */
export function parseComputedConfig(value: Json | null | undefined): ComputedConfig | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (value.kind === "formula" && typeof value.expression === "string" && typeof value.decimals === "number"
      && (FORMULA_FORMATS as readonly unknown[]).includes(value.format)) {
    return { kind: "formula", expression: value.expression, format: value.format as FormulaFormat, decimals: value.decimals };
  }
  if (value.kind === "rollup" && typeof value.rollup === "string") return { kind: "rollup", rollup: value.rollup };
  if (value.kind === "autonumber" && typeof value.prefix === "string" && typeof value.start === "number") {
    return { kind: "autonumber", prefix: value.prefix, start: value.start };
  }
  return null;
}

export type RollupFormat = "count" | "money";
export type Rollup = { key: string; label: string; format: RollupFormat };

/** The closed list of roll-ups per record type (= app.computed_rollups; a unit test reads the migration). */
export const ROLLUPS: Record<FieldObject, Rollup[]> = {
  lead: [{ key: "open_tasks_count", label: "מספר משימות פתוחות", format: "count" }],
  contact: [
    { key: "deals_count", label: "מספר עסקאות", format: "count" },
    { key: "deals_won_count", label: "מספר עסקאות שנסגרו בהצלחה", format: "count" },
    { key: "deals_won_amount", label: "סכום עסקאות שנסגרו בהצלחה", format: "money" },
    { key: "deals_open_amount", label: "סכום עסקאות פתוחות", format: "money" },
    { key: "open_tasks_count", label: "מספר משימות פתוחות", format: "count" },
  ],
  company: [
    { key: "contacts_count", label: "מספר אנשי קשר", format: "count" },
    { key: "deals_count", label: "מספר עסקאות", format: "count" },
    { key: "deals_won_count", label: "מספר עסקאות שנסגרו בהצלחה", format: "count" },
    { key: "deals_won_amount", label: "סכום עסקאות שנסגרו בהצלחה", format: "money" },
    { key: "deals_open_amount", label: "סכום עסקאות פתוחות", format: "money" },
    { key: "open_tasks_count", label: "מספר משימות פתוחות", format: "count" },
  ],
  deal: [
    { key: "open_tasks_count", label: "מספר משימות פתוחות", format: "count" },
    { key: "contacts_count", label: "מספר אנשי קשר בעסקה", format: "count" },
  ],
};

export function rollupOf(type: FieldObject, key: string): Rollup | null {
  return ROLLUPS[type].find((rollup) => rollup.key === key) ?? null;
}

/** The line next to a roll-up a reader sees only in part (owner (543) ב). */
export const ROLLUP_PARTIAL_NOTE = "לפי הרשומות שאתה רואה";

/**
 * FLD-12 (542) ב, (543) ב: the PostgREST column a list sorts and filters a computed field by, or null when it cannot: a
 * formula by its stored value, a roll-up by its stored business-wide figure only for a reader who sees every record, a
 * running number by its own stored value (custom_fields, as every field). The key is the field's own (a-z, 0-9, _).
 */
export function computedListColumn(field: { key: string; type: string; computed?: ComputedConfig | null }): string | null {
  if (!/^[a-z][a-z0-9_]{0,39}$/.test(field.key)) return null;
  if (field.type === "formula") return `stored_formulas->${field.key}`;
  if (field.type === "rollup") return field.computed?.kind === "rollup" && field.computed.partial === false ? `stored_rollups->${field.key}` : null;
  return null;
}

/** {field key: column} of the computed fields a list sorts by (lists pass it to sortColumn). */
export function computedSortColumns(fields: Array<{ key: string; type: string; computed?: ComputedConfig | null }>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const field of fields) {
    const column = computedListColumn(field);
    if (column) out[field.key] = column;
  }
  return out;
}

/** A roll-up's settings with its format from the list; every other setting unchanged. */
export function withRollupFormat(type: FieldObject, config: ComputedConfig | null): ComputedConfig | null {
  if (config?.kind !== "rollup") return config;
  return { ...config, format: rollupOf(type, config.rollup)?.format ?? "count" };
}

/** The custom field types a formula may read, and as what (= app.formula_input_kind). */
export const FORMULA_INPUT_TYPES: Partial<Record<FieldType, FormulaValueType>> = {
  number: "number",
  currency: "number",
  percent: "number",
  rating: "number",
  duration: "number",
  date: "date",
};

export type FormulaBuiltin = { key: string; label: string; type: FormulaValueType };

/** The built-in fields a formula may read (= app.formula_builtins). An amount enters in shekels, as a currency field. */
export const FORMULA_BUILTINS: Record<FieldObject, FormulaBuiltin[]> = {
  lead: [{ key: "builtin:created_on", label: "תאריך יצירה", type: "date" }],
  contact: [{ key: "builtin:created_on", label: "תאריך יצירה", type: "date" }],
  company: [{ key: "builtin:created_on", label: "תאריך יצירה", type: "date" }],
  deal: [
    { key: "builtin:created_on", label: "תאריך יצירה", type: "date" },
    { key: "builtin:amount", label: "סכום העסקה", type: "number" },
    { key: "builtin:expected_close_date", label: "תאריך סגירה צפוי", type: "date" },
  ],
};

/** What a formula may name: label and key, with its type. */
export type FormulaField = { key: string; label: string; type: FormulaValueType };

export function formulaFields(
  type: FieldObject,
  definitions: ReadonlyArray<{ key: string; label: string; type: FieldType; isActive: boolean }>,
): FormulaField[] {
  const custom = definitions.flatMap((field) => {
    const kind = field.isActive ? FORMULA_INPUT_TYPES[field.type] : undefined;
    return kind ? [{ key: field.key, label: field.label, type: kind }] : [];
  });
  return [...FORMULA_BUILTINS[type], ...custom];
}

/**
 * The formula as the person types it ({label}) into the stored form ({key}), or the label that is unknown or named twice.
 * A key typed as such is kept.
 */
export function labelsToKeys(text: string, fields: FormulaField[]): { text: string } | { unknown: string } | { twice: string } {
  let problem: { unknown: string } | { twice: string } | null = null;
  const out = text.replace(/\{([^{}]*)\}/g, (whole, inner: string) => {
    const name = inner.trim();
    const byKey = fields.find((field) => field.key === name);
    if (byKey) return `{${byKey.key}}`;
    const byLabel = fields.filter((field) => field.label.trim() === name);
    if (byLabel.length === 1) return `{${byLabel[0].key}}`;
    if (!problem) problem = byLabel.length > 1 ? { twice: name } : { unknown: name };
    return whole;
  });
  return problem ?? { text: out };
}

/** The stored formula with each key shown as its field's label. */
export function keysToLabels(text: string, fields: FormulaField[]): string {
  return text.replace(/\{([^{}]*)\}/g, (whole, key: string) => {
    const field = fields.find((item) => item.key === key);
    return field ? `{${field.label}}` : whole;
  });
}

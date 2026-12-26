import type { FieldDefinition } from "@/features/custom-fields/types";

import type { Entity } from "./definitions";

// AUT-03: the "X days before or after a date" trigger ('date_reached'). The engine (app.scheduled_date_reached,
// migration 020225) reads {field, days, direction} and runs once per record and date, on the day in the business's
// time zone, from 08:00. These helpers only turn the builder's values into the stored setting and back.

/** The built-in date fields per record type; app.automation_date_fields() in the migration holds the same keys. */
export const DATE_TRIGGER_FIELDS: Record<Entity, Array<{ key: string; label: string }>> = {
  lead: [{ key: "created_at", label: "תאריך היצירה" }],
  contact: [
    { key: "created_at", label: "תאריך היצירה" },
    // HEB-04: a Hebrew birthday comes round by the birth date (offered only by the Hebrew calendar; a Gregorian birthday
    // is the birthday trigger's, and the database refuses it: automation:birth_date_hebrew)
    { key: "birth_date", label: "תאריך הלידה" },
  ],
  company: [{ key: "created_at", label: "תאריך היצירה" }],
  deal: [
    { key: "created_at", label: "תאריך היצירה" },
    { key: "expected_close_date", label: "תאריך הסגירה הצפוי" },
    { key: "renewal_date", label: "תאריך החידוש" },
    { key: "recurring_start_date", label: "תחילת החיוב החוזר" },
  ],
  task: [
    { key: "created_at", label: "תאריך היצירה" },
    { key: "due_at", label: "מועד המשימה" },
  ],
};

export const DATE_TRIGGER_MAX_DAYS = 365;
export const DATE_TRIGGER_HOUR = 8;
export const DATE_DIRECTIONS = ["before", "after", "on"] as const;
export type DateDirection = (typeof DATE_DIRECTIONS)[number];

const CUSTOM_PREFIX = "cf:";
const CUSTOM_DATE_TYPES = new Set(["date", "datetime"]);

type FieldsLookup = { fields: Partial<Record<Entity, FieldDefinition[]>>; hebrewDates?: boolean };

/** The built-in date fields offered only by the Hebrew calendar (HEB-04 review). */
export const HEBREW_ONLY_DATE_FIELDS: ReadonlySet<string> = new Set(["birth_date"]);
export const BIRTH_DATE_HEBREW_ONLY = "תאריך הלידה זמין רק לפי התאריך העברי. ליום הולדת לועזי יש טריגר יום הולדת.";

/**
 * The date fields a rule on this record type may watch: the built-in ones, then the active custom date fields. A birth
 * date only by the Hebrew calendar (`options.hebrew`); without the option every field (for reading a stored rule's label).
 */
export function dateTriggerChoices(entity: Entity, lookups: FieldsLookup, options: { hebrew?: boolean } = {}): Array<{ key: string; label: string }> {
  const custom = (lookups.fields[entity] ?? [])
    .filter((field) => CUSTOM_DATE_TYPES.has(field.type))
    .map((field) => ({ key: `${CUSTOM_PREFIX}${field.key}`, label: field.label }));
  const builtIn = options.hebrew === false ? DATE_TRIGGER_FIELDS[entity].filter((f) => !HEBREW_ONLY_DATE_FIELDS.has(f.key)) : DATE_TRIGGER_FIELDS[entity];
  return [...builtIn, ...custom];
}

// HEB-04: "calendar": "hebrew" = every year on the day the date comes round by the Hebrew calendar (plan key hebrew_dates)
export type DateTriggerConfig = { field: string; days: number; direction: "before" | "after"; calendar?: "hebrew" };

export const HEBREW_DATES_MISSING = "אוטומציה לפי תאריך עברי אינה כלולה בחבילה הנוכחית.";

/** The builder's values -> the stored trigger setting, or a Hebrew message. "On the day" is 0 days after. */
export function dateTriggerConfig(
  entity: Entity,
  input: { field?: string; days?: number; direction?: DateDirection; calendar?: "hebrew" },
  lookups: FieldsLookup,
): DateTriggerConfig | string {
  if (!input.field) return "יש לבחור שדה תאריך.";
  if (input.calendar === "hebrew" && !lookups.hebrewDates) return HEBREW_DATES_MISSING;
  const calendar = input.calendar === "hebrew" ? { calendar: "hebrew" as const } : {};
  if (HEBREW_ONLY_DATE_FIELDS.has(input.field) && input.calendar !== "hebrew") return BIRTH_DATE_HEBREW_ONLY;
  if (!dateTriggerChoices(entity, lookups).some((choice) => choice.key === input.field)) return "שדה התאריך שנבחר כבר לא קיים או מוסתר.";
  const direction = input.direction ?? "on";
  if (direction === "on") return { field: input.field, days: 0, direction: "after", ...calendar };
  const days = input.days ?? 0;
  if (!Number.isInteger(days) || days < 1 || days > DATE_TRIGGER_MAX_DAYS) return `יש לבחור בין 1 ל-${DATE_TRIGGER_MAX_DAYS} ימים.`;
  return { field: input.field, days, direction, ...calendar };
}

/** A stored setting -> the builder's values. */
export function dateTriggerDraft(config: Record<string, unknown>): { field: string; days: string; direction: DateDirection; hebrew: boolean } {
  const field = typeof config.field === "string" ? config.field : "";
  const days = typeof config.days === "number" ? config.days : 0;
  const direction: DateDirection = days === 0 ? "on" : config.direction === "before" ? "before" : "after";
  return { field, days: days === 0 ? "1" : String(days), direction, hebrew: config.calendar === "hebrew" };
}

/** "30 ימים לפני תאריך החידוש", "ביום תאריך היצירה", "יום אחד אחרי מועד המשימה". */
export function describeDateTrigger(entity: Entity, config: Record<string, unknown>, lookups: FieldsLookup): string {
  const field = typeof config.field === "string" ? config.field : "";
  const label = dateTriggerChoices(entity, lookups).find((choice) => choice.key === field)?.label ?? "שדה תאריך שנמחק או הוסתר";
  const days = typeof config.days === "number" ? config.days : 0;
  const hebrew = config.calendar === "hebrew" ? " (לפי התאריך העברי, כל שנה)" : "";
  if (days === 0) return `ביום ${label}${hebrew}`;
  const amount = days === 1 ? "יום אחד" : `${days} ימים`;
  return `${amount} ${config.direction === "before" ? "לפני" : "אחרי"} ${label}${hebrew}`;
}

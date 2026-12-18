// AUT-05: the builder's conditions: "or" groups, a condition on a linked record, working hours and the weekday.
// Stored shape and engine rule: migration automation_conditions and condition-match.ts.
// Owner (727) ג: "answered / not answered" of a lead rule ({kind: "answered", value: true|false}, migration
// automation_answered_condition), on the lead itself; owner (734) ב, also on a task rule, on the lead the task is linked to
// ({kind: "answered", value, on: "lead"}, migration ai_tag_answered_answers). The database refuses it anywhere else (733) ב.

import type { Json } from "@/lib/database.types";

import type { FieldDefinition } from "@/features/custom-fields/types";

import {
  cfConditionFields,
  cfFieldKey,
  cfKind,
  cfOpLabel,
  cfValueProblem,
  CF_NO_VALUE_OPS,
  isCfKey,
  isCfOp,
  isSensitiveField,
  SENSITIVE_CONDITION_MESSAGE,
  type CfKind,
} from "./cf-conditions";
import type { ConditionLink } from "./condition-match";
import { CONDITIONS, TASK_TYPES, type ConditionOption, type Entity } from "./definitions";
import type { Lookups } from "./queries";

/**
 * A condition in the builder: a field condition (on the record itself, or on a linked one), or a time condition.
 * AUT-15: a custom field condition has key "cf:<field key>" and its operator in `op`.
 */
export type ConditionLeaf = { key: string; value: string; on?: ConditionLink; op?: string };
/** An "or" group: one of its conditions is enough. */
export type ConditionGroup = { any: ConditionLeaf[] };
export type ConditionItem = ConditionLeaf | ConditionGroup;

export const MAX_CONDITION_ITEMS = 10;
export const MAX_GROUP_ITEMS = 10;
export const MAX_CONDITION_LEAVES = 20;

export const isGroup = (item: ConditionItem): item is ConditionGroup => "any" in item;

/** The linked records a rule's record type can test, by the column that points at them (owner: basic fields only). */
export const LINKS_FOR: Record<Entity, ConditionLink[]> = {
  lead: [],
  contact: ["company"],
  company: [],
  deal: ["contact", "company"],
  task: ["lead", "contact", "company", "deal"],
};

export const LINK_LABELS: Record<ConditionLink, string> = {
  contact: "איש הקשר",
  company: "החברה",
  deal: "העסקה",
  lead: "הליד",
};

/** Time conditions, judged when the rule runs (and again at a retry). */
export const TIME_CONDITIONS = [
  { key: "hours", label: "שעות העבודה של האחראי" },
  { key: "weekday", label: "היום בשבוע" },
] as const;
export const HOURS_CHOICES = [
  { value: "in", label: "בשעות העבודה" },
  { value: "out", label: "מחוץ לשעות העבודה" },
] as const;
/** 0 = Sunday, as the engine counts. */
export const WEEKDAYS = ["א׳", "ב׳", "ג׳", "ד׳", "ה׳", "ו׳", "ש׳"] as const;

const isTimeKey = (key: string) => TIME_CONDITIONS.some((t) => t.key === key);

/**
 * Owner (727) ג: whether a person answered the lead (the waiting-leads rule: a non-private contact entry a person logged,
 * app.lead_answered), judged when the rule runs, again after a wait and at a retry. Lead rules on the lead itself, and
 * (734) ב task rules on their linked lead (no lead or a lead in the recycle bin: it does not hold).
 */
export const ANSWERED_CONDITION = { key: "answered", label: "מענה לליד" } as const;
export const ANSWERED_CHOICES = [
  { value: "no", label: "הליד לא נענה" },
  { value: "yes", label: "הליד נענה" },
] as const;
const isAnsweredKey = (key: string) => key === ANSWERED_CONDITION.key;
export const ANSWERED_PLACE_MESSAGE = "התנאי \"מענה לליד\" חל רק באוטומציה של לידים, על הליד עצמו, או באוטומציה של משימות, על הליד שהמשימה מקושרת אליו.";
/** Where a rule may test "answered" (= app.automation_answered_misplaced): a lead rule on the lead, a task rule on its lead. */
export const answeredOffered = (entity: Entity, on?: ConditionLink) => (entity === "lead" && !on) || (entity === "task" && on === "lead");
/** The "on" an answered condition takes on a rule of this record type (the builder's and the draft's default). */
export const answeredOn = (entity: Entity): ConditionLink | undefined => (entity === "task" ? "lead" : undefined);

/** The field conditions offered for a record type, on the record itself or on one linked record. */
export function fieldConditionsFor(entity: Entity, on?: ConditionLink): ConditionOption[] {
  const target: Entity = on ?? entity;
  return CONDITIONS.filter((c) => c.entities.includes(target));
}

export function knownConditionKey(key: string): boolean {
  return isTimeKey(key) || isAnsweredKey(key) || isCfKey(key) || CONDITIONS.some((c) => c.key === key);
}

type FieldObject = "lead" | "contact" | "company" | "deal";
const FIELD_OBJECTS: readonly string[] = ["lead", "contact", "company", "deal"];

/** AUT-15: the record type whose custom fields a leaf reads (the rule's own, or a linked one), or null (a task has none). */
export function cfTarget(entity: Entity, on?: ConditionLink): FieldObject | null {
  const target = on ?? entity;
  if (on && !LINKS_FOR[entity].includes(on)) return null;
  return FIELD_OBJECTS.includes(target) ? (target as FieldObject) : null;
}

/** AUT-15: the custom fields a condition on this record (or linked record) may test, with their operators. */
export function cfFieldsFor(entity: Entity, on: ConditionLink | undefined, fields: Partial<Record<FieldObject, FieldDefinition[]>> | undefined) {
  const target = cfTarget(entity, on);
  return target ? cfConditionFields(fields?.[target]) : [];
}

/** A typed amount (shekels, may be negative) -> agorot text, or null. */
function shekelsText(value: string): string | null {
  const text = value.replace(/[,\s₪]/g, "");
  if (!/^-?[0-9]+(\.[0-9]+)?$/.test(text)) return null;
  const agorot = Math.round(Number(text) * 100);
  return Number.isSafeInteger(agorot) ? String(agorot) : null;
}

/** AUT-15: a builder custom field condition as one comparable text (key, operator, value, linked record). */
function cfLeafText(leaf: ConditionLeaf): string {
  return JSON.stringify([leaf.key, leaf.op ?? "", (leaf.value ?? "").trim(), leaf.on ?? ""]);
}

/**
 * AUT-15: the custom field conditions the rule already holds (its conditions and every step's, as saved), by how the
 * builder shows them. As the database (app.automations_conditions_check), a held condition is saved again unchanged even
 * when its field was hidden or its option removed since.
 */
function heldCfLeaves(entity: Entity, lookups: Lookups): Map<string, StoredCondition> {
  const held = new Map<string, StoredCondition>();
  const add = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (typeof item !== "object" || item === null) continue;
      const leaves = Array.isArray((item as DbCondition).any) ? ((item as DbCondition).any as unknown[]) : [item];
      for (const c of leaves) {
        if (typeof c !== "object" || c === null || Array.isArray(c)) continue;
        if (typeof (c as DbCondition).field !== "string" || !isCfKey((c as DbCondition).field as string)) continue;
        const leaf = leafFromDb(c as DbCondition, entity, lookups.fields);
        if (leaf) held.set(cfLeafText(leaf), c as StoredCondition);
      }
    }
  };
  add(lookups.storedConditions);
  for (const step of lookups.storedActions ?? []) {
    if (typeof step === "object" && step !== null) add((step as DbCondition).conditions);
  }
  return held;
}

/** AUT-15: one builder custom field condition -> its stored form, or an error message. */
function cfLeafToDb(leaf: ConditionLeaf, entity: Entity, lookups: Lookups, held?: Map<string, StoredCondition>): StoredCondition | string {
  const kept = held?.get(cfLeafText(leaf));
  if (kept) return kept;
  const target = cfTarget(entity, leaf.on);
  if (!target) return "לרשומה הזאת אין שדות מותאמים לבדיקה.";
  const found = cfFieldsFor(entity, leaf.on, lookups.fields).find((f) => f.field.key === cfFieldKey(leaf.key));
  if (!found) return "השדה שבתנאי כבר לא פעיל או לא מתאים לתנאי. יש להסיר את התנאי.";
  // owner (795) ג: a new or changed condition on a sensitive field is an owner's or an admin's (a held one returned above)
  if (isSensitiveField(found.field) && !lookups.ruleAdmin) return SENSITIVE_CONDITION_MESSAGE;
  const op = leaf.op;
  if (!isCfOp(op) || !found.ops.includes(op)) return "יש לבחור איך לבדוק את השדה בתנאי.";
  let value: string | undefined = CF_NO_VALUE_OPS.includes(op) ? undefined : leaf.value.trim();
  if (value !== undefined && found.field.type === "currency") {
    const agorot = value === "" ? null : shekelsText(value);
    if (agorot === null) return "יש להזין סכום תקין בתנאי.";
    value = agorot;
  } else if (value !== undefined && found.kind === "number") {
    value = value.replace(/,/g, "");
  }
  const problem = cfValueProblem(found.kind, op, value, found.field.options);
  if (problem) return problem;
  const stored: StoredCondition = value === undefined ? { field: leaf.key, op } : { field: leaf.key, op, value };
  return leaf.on ? { ...stored, on: leaf.on } : stored;
}

/** The weekday choice as stored in the builder: "0,2,4" -> [0, 2, 4] (sorted, unique, 0..6), or null when none is valid. */
export function weekdaysFrom(value: string): number[] | null {
  const days = [...new Set(value.split(",").map((d) => d.trim()).filter((d) => /^[0-6]$/.test(d)).map(Number))].sort((a, b) => a - b);
  return days.length > 0 ? days : null;
}

export function countLeaves(items: ConditionItem[]): number {
  return items.reduce((sum, item) => sum + (isGroup(item) ? item.any.length : 1), 0);
}

type DbCondition = Record<string, unknown>;
type StoredCondition = Record<string, Json>;
const has = (list: Array<{ id: string }>, id: string | undefined) => !id || list.some((item) => item.id === id);

/** One builder condition -> its stored form, or an error message. */
function leafToDb(leaf: ConditionLeaf, entity: Entity, lookups: Lookups, held?: Map<string, StoredCondition>): StoredCondition | string {
  if (leaf.key === "hours") {
    if (leaf.on) return "תנאי הזמן חל על הרשומה עצמה.";
    if (leaf.value !== "in" && leaf.value !== "out") return "יש לבחור בשעות העבודה או מחוץ להן.";
    return { kind: "hours", value: leaf.value };
  }
  if (leaf.key === "weekday") {
    if (leaf.on) return "תנאי הזמן חל על הרשומה עצמה.";
    const days = weekdaysFrom(leaf.value);
    if (!days) return "יש לבחור לפחות יום אחד.";
    return { kind: "weekday", days };
  }
  if (isAnsweredKey(leaf.key)) {
    if (!answeredOffered(entity, leaf.on)) return ANSWERED_PLACE_MESSAGE;
    if (leaf.value !== "yes" && leaf.value !== "no") return "יש לבחור אם הליד נענה או לא.";
    return leaf.on ? { kind: "answered", value: leaf.value === "yes", on: leaf.on } : { kind: "answered", value: leaf.value === "yes" };
  }
  if (leaf.on && !LINKS_FOR[entity].includes(leaf.on)) return "הרשומה המקושרת לא מתאימה לסוג הרשומה.";
  if (isCfKey(leaf.key)) return cfLeafToDb(leaf, entity, lookups, held);
  const option = CONDITIONS.find((c) => c.key === leaf.key);
  if (!option || !option.entities.includes(leaf.on ?? entity)) return "אחד התנאים לא מתאים לסוג הרשומה.";
  let value: string | undefined = leaf.value || undefined;
  if (option.input === "source" && !has(lookups.sources, value)) return "המקור שנבחר כבר לא קיים.";
  if (option.input === "status" && !has(lookups.statuses, value)) return "הסטטוס שנבחר כבר לא קיים.";
  if (option.input === "tag" && !has(lookups.tags, value)) return "התגית שנבחרה כבר לא קיימת.";
  if (option.input === "pipeline" && !has(lookups.pipelines, value)) return "תהליך המכירה שנבחר כבר לא קיים.";
  if (option.input === "shekels") {
    const shekels = Number(String(value).replace(/[,\s₪]/g, ""));
    if (!Number.isFinite(shekels) || shekels < 0) return "יש להזין סכום תקין בתנאי.";
    value = String(Math.round(shekels * 100));
  }
  const stored: StoredCondition =
    option.op === "empty" || value === undefined ? { field: option.field, op: option.op } : { field: option.field, op: option.op, value };
  return leaf.on ? { ...stored, on: leaf.on } : stored;
}

/** The builder's conditions -> the stored list, or an error message. */
export function conditionsToDb(items: ConditionItem[], entity: Entity, lookups: Lookups): StoredCondition[] | string {
  if (items.length > MAX_CONDITION_ITEMS) return `עד ${MAX_CONDITION_ITEMS} תנאים.`;
  if (countLeaves(items) > MAX_CONDITION_LEAVES) return `עד ${MAX_CONDITION_LEAVES} תנאים בסך הכול, כולל אלה שבתוך קבוצות "או".`;
  const held = heldCfLeaves(entity, lookups);
  const out: StoredCondition[] = [];
  for (const item of items) {
    if (isGroup(item)) {
      if (item.any.length < 2 || item.any.length > MAX_GROUP_ITEMS) return `בקבוצת "או" יש 2 עד ${MAX_GROUP_ITEMS} תנאים.`;
      const any: StoredCondition[] = [];
      for (const leaf of item.any) {
        const stored = leafToDb(leaf, entity, lookups, held);
        if (typeof stored === "string") return stored;
        any.push(stored);
      }
      out.push({ any });
    } else {
      const stored = leafToDb(item, entity, lookups, held);
      if (typeof stored === "string") return stored;
      out.push(stored);
    }
  }
  return out;
}

const str = (value: unknown) => (value === undefined || value === null ? "" : String(value));
const linkOf = (value: unknown): ConditionLink | undefined =>
  typeof value === "string" && (["contact", "company", "deal", "lead"] as string[]).includes(value) ? (value as ConditionLink) : undefined;

/** One stored condition -> the builder's, or null when the builder does not know it (it is then left out). */
function leafFromDb(c: DbCondition, entity: Entity, fields?: Lookups["fields"]): ConditionLeaf | null {
  if (c.kind === "hours") return c.value === "in" || c.value === "out" ? { key: "hours", value: c.value } : null;
  if (c.kind === "weekday") return Array.isArray(c.days) ? { key: "weekday", value: c.days.map(String).join(",") } : null;
  if (c.kind === "answered") {
    const on = linkOf(c.on);
    if ((c.on !== undefined && !on) || typeof c.value !== "boolean" || !answeredOffered(entity, on)) return null;
    return { key: "answered", value: c.value ? "yes" : "no", ...(on ? { on } : {}) };
  }
  const on = linkOf(c.on);
  if (c.on !== undefined && (!on || !LINKS_FOR[entity].includes(on))) return null;
  // AUT-15: a custom field condition is kept even when its field is no longer offered (saving then asks to remove it)
  if (typeof c.field === "string" && isCfKey(c.field)) {
    if (!isCfOp(c.op) || !cfTarget(entity, on)) return null;
    const def = cfFieldsFor(entity, on, fields).find((f) => f.field.key === cfFieldKey(c.field as string));
    let value = str(c.value);
    if (def?.field.type === "currency" && value !== "" && /^-?[0-9]+$/.test(value)) value = String(Number(value) / 100);
    return { key: c.field, op: c.op, value, ...(on ? { on } : {}) };
  }
  const option = CONDITIONS.find((o) => o.field === c.field && o.op === c.op && o.entities.includes(on ?? entity));
  if (!option) return null;
  const value = option.input === "shekels" ? str(Number(c.value ?? 0) / 100) : str(c.value);
  return { key: option.key, value: option.input === "none" ? "" : value, ...(on ? { on } : {}) };
}

/** The stored list -> the builder's conditions (unknown ones left out; a group left with one condition becomes that one). */
export function conditionsFromDb(stored: DbCondition[], entity: Entity, fields?: Lookups["fields"]): ConditionItem[] {
  return stored.flatMap((c): ConditionItem[] => {
    if (Array.isArray(c.any)) {
      const any = (c.any as DbCondition[]).flatMap((sub) => {
        const leaf = typeof sub === "object" && sub !== null ? leafFromDb(sub, entity, fields) : null;
        return leaf ? [leaf] : [];
      });
      if (any.length === 0) return [];
      return any.length === 1 ? [any[0]] : [{ any }];
    }
    const leaf = leafFromDb(c, entity, fields);
    return leaf ? [leaf] : [];
  });
}

const nameIn = (list: Array<{ id: string; name: string }>, id: unknown) => list.find((item) => item.id === id)?.name ?? "(נמחק)";

function describeLeaf(c: DbCondition, lookups: Lookups, entity?: Entity): string {
  if (c.kind === "hours") return c.value === "out" ? "מחוץ לשעות העבודה של האחראי" : "בשעות העבודה של האחראי";
  if (c.kind === "weekday") {
    const days = Array.isArray(c.days) ? c.days.filter((d): d is number => typeof d === "number" && d >= 0 && d <= 6) : [];
    return days.length === 1 ? `ביום ${WEEKDAYS[days[0]]}` : `בימים ${days.map((d) => WEEKDAYS[d]).join(", ")}`;
  }
  if (c.kind === "answered") {
    if (typeof c.value !== "boolean") return "תנאי לא מוכר";
    const text = ANSWERED_CHOICES.find((choice) => choice.value === (c.value ? "yes" : "no"))!.label;
    const on = linkOf(c.on);
    return on ? `${LINK_LABELS[on]}: ${text}` : text;
  }
  if (typeof c.field === "string" && isCfKey(c.field)) return describeCfLeaf(c, lookups, entity);
  const option = CONDITIONS.find((o) => o.field === c.field && o.op === c.op);
  if (!option) return "תנאי לא מוכר";
  let text: string;
  switch (option.input) {
    case "source":
      text = `${option.label} ${nameIn(lookups.sources, c.value)}`;
      break;
    case "status":
      text = `${option.label} ${nameIn(lookups.statuses, c.value)}`;
      break;
    case "tag":
      text = `${option.label} ${nameIn(lookups.tags, c.value)}`;
      break;
    case "pipeline":
      text = `${option.label} ${nameIn(lookups.pipelines, c.value)}`;
      break;
    case "shekels":
      text = `${option.label} ${(Number(c.value) / 100).toLocaleString("he-IL")}`;
      break;
    case "task_type":
      text = `${option.label} ${TASK_TYPES.find((t) => t.value === c.value)?.label ?? c.value}`;
      break;
    default:
      text = option.label;
  }
  const on = linkOf(c.on);
  return on ? `${LINK_LABELS[on]}: ${text}` : text;
}

/** AUT-15: a custom field condition in Hebrew ("<field> שווה ל<value>"); a field no longer active reads "(שדה שהוסר)". */
function describeCfLeaf(c: DbCondition, lookups: Lookups, entity?: Entity): string {
  const on = linkOf(c.on);
  const key = cfFieldKey(String(c.field));
  // the field of the record the condition reads: the linked one, else the rule's own (a task has none)
  const target = on ?? entity;
  const def = target && (FIELD_OBJECTS as readonly string[]).includes(target) ? lookups.fields?.[target as FieldObject]?.find((f) => f.key === key) : undefined;
  const kind: CfKind | null = cfKind(def?.type);
  const op = isCfOp(c.op) ? c.op : null;
  if (!op) return "תנאי לא מוכר";
  const label = def ? def.label : "(שדה שהוסר)";
  let value = str(c.value);
  if (def?.type === "currency" && /^-?[0-9]+$/.test(value)) value = `${(Number(value) / 100).toLocaleString("he-IL")} ₪`;
  const opText = cfOpLabel(kind ?? "text", op);
  const text = CF_NO_VALUE_OPS.includes(op) || value === "" ? `${label} ${opText}` : `${label} ${opText}${opText.endsWith("-") ? "" : " "}${value}`;
  return on ? `${LINK_LABELS[on]}: ${text}` : text;
}

/** One line per stored condition, in Hebrew; an "or" group reads "אחד מאלה: … או …". */
export function describeConditions(stored: DbCondition[], lookups: Lookups, entity?: Entity): string[] {
  return stored.map((c) =>
    Array.isArray(c.any)
      ? `אחד מאלה: ${(c.any as DbCondition[]).map((sub) => (typeof sub === "object" && sub !== null ? describeLeaf(sub, lookups, entity) : "תנאי לא מוכר")).join(" או ")}`
      : describeLeaf(c, lookups, entity),
  );
}

/**
 * Keeps the conditions that still fit a record type (after the trigger changes); a group left with one becomes that one.
 * AUT-15: with `fields` (the record type changed), a custom field condition stays only when its field is offered there.
 */
export function fitConditions(items: ConditionItem[], entity: Entity, fields?: Lookups["fields"]): ConditionItem[] {
  const fits = (leaf: ConditionLeaf) =>
    isCfKey(leaf.key)
      ? cfTarget(entity, leaf.on) !== null &&
        (fields === undefined || cfFieldsFor(entity, leaf.on, fields).some((f) => f.field.key === cfFieldKey(leaf.key)))
      : isTimeKey(leaf.key)
      ? !leaf.on
      : isAnsweredKey(leaf.key)
      ? answeredOffered(entity, leaf.on)
      : (!leaf.on || LINKS_FOR[entity].includes(leaf.on)) && fieldConditionsFor(entity, leaf.on).some((c) => c.key === leaf.key);
  return items.flatMap((item): ConditionItem[] => {
    if (!isGroup(item)) return fits(item) ? [item] : [];
    const any = item.any.filter(fits);
    return any.length === 0 ? [] : any.length === 1 ? [any[0]] : [{ any }];
  });
}

/** What the builder sends: an empty value is left out (the server asks for it where it is needed). */
export function conditionsPayload(items: ConditionItem[]): unknown[] {
  const leaf = (l: ConditionLeaf) => ({ key: l.key, ...(l.value ? { value: l.value } : {}), ...(l.on ? { on: l.on } : {}), ...(l.op ? { op: l.op } : {}) });
  return items.map((item) => (isGroup(item) ? { any: item.any.map(leaf) } : leaf(item)));
}

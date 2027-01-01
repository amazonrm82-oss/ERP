import type { Json } from "@/lib/database.types";
import { RECORD_TYPES } from "@/lib/record-types";

import type { PrivacyClass } from "@/features/privacy-center/classes";

import type { ComputedConfig } from "@/features/computed-fields/config";

import type { FieldCondition } from "./conditions";

// Objects that carry custom fields (field_definitions.object_type).
export const FIELD_OBJECTS = ["lead", "contact", "company", "deal"] as const;
export type FieldObject = (typeof FIELD_OBJECTS)[number];

export const FIELD_OBJECT_LABELS: Record<FieldObject, string> = {
  lead: RECORD_TYPES.lead.plural,
  contact: RECORD_TYPES.contact.plural,
  company: RECORD_TYPES.company.plural,
  deal: RECORD_TYPES.deal.plural,
};

// PRD-01 follow-up: products carry custom fields too (field_definitions.object_type 'product'). A product is not a record:
// its fields have no conditions, record links, files, members, unique values or computed values (the database refuses them,
// trigger field_definitions_aa_product_check), so FIELD_OBJECTS (the record types) stays as it is and the screens that
// manage fields take a FieldOwner.
export const FIELD_OWNERS = [...FIELD_OBJECTS, "product"] as const;
// FLD-13: a custom object type's fields live under field_definitions.object_type 'custom:<type id>'. Like a product, a
// custom object is not one of the record types: plain field types only, no conditions, unique values or computed values
// (trigger field_definitions_ab_custom_object_check).
export type CustomFieldOwner = `custom:${string}`;
export type FieldOwner = (typeof FIELD_OWNERS)[number] | CustomFieldOwner;

export const FIELD_OWNER_LABELS: Record<(typeof FIELD_OWNERS)[number], string> = { ...FIELD_OBJECT_LABELS, product: "מוצרים" };

const CUSTOM_OWNER = /^custom:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** FLD-13: the field owner of a custom object type (its id, lower case). */
export function customFieldOwner(typeId: string): CustomFieldOwner {
  return `custom:${typeId.toLowerCase()}`;
}

export function isCustomFieldOwner(value: unknown): value is CustomFieldOwner {
  return typeof value === "string" && CUSTOM_OWNER.test(value);
}

export function isFieldOwner(value: unknown): value is FieldOwner {
  return typeof value === "string" && ((FIELD_OWNERS as readonly string[]).includes(value) || CUSTOM_OWNER.test(value));
}

/** True for a record type (lead, contact, company, deal), false for products and custom objects. */
export function isRecordFieldObject(owner: FieldOwner): owner is FieldObject {
  return (FIELD_OBJECTS as readonly string[]).includes(owner);
}

// Every field type the database accepts (FLD-01 added eight to the screens; FLD-06 part A added rich_text,
// duration and status; part B address, record_link and file). A new type also needs its decision in every place listed
// in type-decisions.ts.
export const FIELD_TYPES = [
  "text", "long_text", "number", "currency", "percent", "rating", "select", "multi_select", "checkbox",
  "date", "datetime", "phone", "email", "url", "il_id", "il_company_id", "user",
  "rich_text", "duration", "status",
  "address", "record_link", "file",
  // FLD-12: computed (src/features/computed-fields/config.ts); never typed into a form
  "formula", "rollup", "autonumber",
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export const FIELD_TYPE_LABELS: Record<FieldType, string> = {
  text: "טקסט קצר",
  long_text: "טקסט ארוך",
  number: "מספר",
  currency: "סכום בשקלים",
  percent: "אחוז",
  rating: "דירוג (1 עד 5)",
  select: "בחירה מרשימה",
  multi_select: "בחירה מרובה מרשימה",
  checkbox: "כן / לא",
  date: "תאריך",
  datetime: "תאריך ושעה",
  phone: "טלפון",
  email: "אימייל",
  url: "קישור",
  il_id: "תעודת זהות",
  il_company_id: "ח.פ. / מספר עוסק",
  user: "משתמש בעסק",
  rich_text: "טקסט מעוצב",
  duration: "משך זמן",
  status: "סטטוס צבעוני",
  address: "כתובת",
  record_link: "קישור לרשומה",
  file: "קובץ",
  formula: "נוסחה (מחושב)",
  rollup: "סיכום מרשומות מקושרות (מחושב)",
  autonumber: "מספור רץ (מחושב)",
};

// PRD-01 follow-up: the types a product field may not be (= field_definitions_aa_product_check; a unit test reads the
// migration)
export const PRODUCT_FIELD_EXCLUDED_TYPES = ["user", "record_link", "file", "formula", "rollup", "autonumber"] as const satisfies readonly FieldType[];

/** The field types offered for an owner's new field. */
export function fieldTypesFor(owner: FieldOwner): readonly FieldType[] {
  // FLD-13: a custom object's fields follow the product rule (the same list in field_definitions_ab_custom_object_check)
  return owner === "product" || isCustomFieldOwner(owner) ? FIELD_TYPES.filter((type) => !(PRODUCT_FIELD_EXCLUDED_TYPES as readonly string[]).includes(type)) : FIELD_TYPES;
}

// FLD-06 part B: what a record_link field may point at (field_definitions.link_target, constraint
// field_definitions_link_target_check)
export const LINK_TARGETS = FIELD_OBJECTS;
export type LinkTarget = FieldObject;
export function isLinkTarget(value: unknown): value is LinkTarget {
  return typeof value === "string" && (LINK_TARGETS as readonly string[]).includes(value);
}

/** FLD-06 part B: how a record link or a file value is shown, read for the page with the viewer's session. */
export type FieldRef = { label: string; href: string | null };

// types whose choices are typed in the field settings
export const TYPES_WITH_OPTIONS: readonly FieldType[] = ["select", "multi_select", "status"];

export type FieldDefinition = {
  id: string;
  key: string;
  label: string;
  type: FieldType;
  // select, multi_select and status: the choices, in order
  options: string[];
  // FLD-06 status: each option's palette key (status-colors.ts); a missing one shows neutral
  optionColors?: Record<string, string>;
  // user: the business's members, filled in when the definitions are read
  choices?: Array<{ value: string; label: string }>;
  // FLD-06 part B: a record_link field's target type
  linkTarget?: LinkTarget | null;
  // FLD-06 part B: the record links' and files' names for this page, by id (filled by withFieldRefs); an id that is
  // missing here is shown neutrally ("רשומה" / "קובץ"), never by its id
  refs?: Record<string, FieldRef>;
  // FLD-06 part B: the business, for the record link picker and the file field's upload
  orgId?: string;
  // DEAL-05's built-in contact: asked with the contact search picker of this business instead of a list of choices
  contactPicker?: { orgId: string };
  isRequired: boolean;
  isActive: boolean;
  helpText: string | null;
  // FLD-07 settings (src/features/custom-fields/settings.ts); absent = off / none
  isUnique?: boolean;
  isReadOnly?: boolean;
  defaultValue?: Json | null;
  // FLD-09 (src/features/custom-fields/conditions.ts); absent = none
  condition?: FieldCondition | null;
  // FLD-09 part B: set by the database when a deleted pipeline left the field with no condition; cleared when
  // the field is saved again (settings list only)
  conditionRemovedAt?: string | null;
  // PRK-01: marked as personal or sensitive information (privacy center); absent or null = not marked
  privacyClass?: PrivacyClass | null;
  // FLD-12: a computed field's settings (formula, rollup, autonumber); absent for every other type
  computed?: ComputedConfig | null;
};

export function isFieldType(value: string): value is FieldType {
  return (FIELD_TYPES as readonly string[]).includes(value);
}

/** Form input name of a custom field. */
export function inputName(key: string): string {
  return `cf_${key}`;
}

export type CustomValues = Record<string, Json | undefined>;

export function asCustomValues(value: Json): CustomValues {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

/**
 * FLD-06 part B: a list sorts by a custom field's stored value; a record link or a file holds an id, so it does not sort.
 * FLD-12: a running number sorts by its stored value; owner (542) ב: a formula by its stored value (stored_formulas);
 * owner (543) ב: a roll-up only for a reader who sees every record (stored_rollups, the definitions mark the others partial).
 */
export function sortableField(field: Pick<FieldDefinition, "type" | "computed">): boolean {
  if (field.type === "rollup") return field.computed?.kind === "rollup" && field.computed.partial === false;
  return field.type !== "record_link" && field.type !== "file";
}

/** FLD-12: a formula, a roll-up or a running number: shown, never typed in. */
export function isComputedField(field: Pick<FieldDefinition, "type">): boolean {
  return field.type === "formula" || field.type === "rollup" || field.type === "autonumber";
}

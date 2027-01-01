// FLD-13 (wave 6, reduced form; owner (1147) ב): custom objects, a list, a card and fields only. No automations, no
// reports. The database rules are in migration custom_objects (public.custom_object_types, public.custom_object_records,
// field_definitions.object_type 'custom:<type id>').

/** At most 10 types per business (app.custom_object_types_guard). */
export const CUSTOM_OBJECT_TYPES_MAX = 10;
export const CUSTOM_OBJECT_NAME_MAX = 40;
export const CUSTOM_OBJECT_TITLE_MAX = 200;
/** Records per page of a type's list. */
export const CUSTOM_OBJECT_PAGE_SIZE = 50;

/** The closed list of icons a type may carry (= the check on custom_object_types.icon; a unit test reads the migration). */
export const CUSTOM_OBJECT_ICONS = ["home", "building", "calendar", "tag", "form", "order", "quote", "users", "bolt", "board", "check"] as const;
export type CustomObjectIcon = (typeof CUSTOM_OBJECT_ICONS)[number];

export const CUSTOM_OBJECT_ICON_LABELS: Record<CustomObjectIcon, string> = {
  home: "בית (נכס)",
  building: "בניין",
  calendar: "לוח שנה (קורס, אירוע)",
  tag: "תגית",
  form: "טופס (פוליסה, חוזה)",
  order: "חבילה",
  quote: "מסמך",
  users: "אנשים",
  bolt: "ברק",
  board: "לוח",
  check: "וי",
};

export function isCustomObjectIcon(value: unknown): value is CustomObjectIcon {
  return typeof value === "string" && (CUSTOM_OBJECT_ICONS as readonly string[]).includes(value);
}

export type CustomObjectType = {
  id: string;
  singular: string;
  plural: string;
  icon: CustomObjectIcon | null;
  isActive: boolean;
  position: number;
};

export type CustomObjectRecord = {
  id: string;
  typeId: string;
  title: string;
  customFields: Record<string, unknown>;
  contactId: string | null;
  dealId: string | null;
  ownerId: string | null;
  createdAt: string;
  updatedAt: string;
};

/** A type's name as typed: trimmed, 1..40 characters, one line. Null when it does not fit. */
export function cleanTypeName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim();
  if (name.length === 0 || name.length > CUSTOM_OBJECT_NAME_MAX) return null;
  if ([...name].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)) return null;
  return name;
}

/** A record's title as typed: trimmed, 1..200 characters, one line. Null when it does not fit. */
export function cleanRecordTitle(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const title = value.trim();
  if (title.length === 0 || title.length > CUSTOM_OBJECT_TITLE_MAX) return null;
  if ([...title].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)) return null;
  return title;
}

// PRK-03: the pure parts of the personal data access log (what each entry is called), unit-tested.

export const ACCESS_KINDS = ["view", "export", "delete"] as const;
export type AccessKind = (typeof ACCESS_KINDS)[number];

export const ACCESS_KIND_LABELS: Record<AccessKind, string> = {
  view: "צפייה",
  export: "ייצוא",
  delete: "מחיקה",
};

export const ACCESS_RECORD_TYPES = ["lead", "contact", "company", "deal"] as const;
export type AccessRecordType = (typeof ACCESS_RECORD_TYPES)[number];

export function isAccessKind(value: string): value is AccessKind {
  return (ACCESS_KINDS as readonly string[]).includes(value);
}

export function isAccessRecordType(value: string): value is AccessRecordType {
  return (ACCESS_RECORD_TYPES as readonly string[]).includes(value);
}

// what the database's action codes mean on this screen
const ACTION_LABELS: Record<string, string> = {
  card: "צפייה בכרטיס",
  file: "פתיחת קובץ",
  // ANS-659: a list or get of the record through the public API, with the key's member's rights
  api: "קריאה דרך ה-API",
  // RVW-219 ב: a customer's email reply forwarded to the person by email (EML-04)
  email_forward: "העברת תשובת לקוח במייל",
  support_open: "כניסת צוות התמיכה (צפייה)",
  export: "ייצוא",
  person_export: "ייצוא כל המידע על האדם",
  trash: "העברה לסל המחזור",
  delete: "מחיקה לצמיתות",
  erase: "מחיקת פרטים מהיומן (בקשת פרטיות)",
  person_erase: "מחיקת אדם מכל מקום (בקשת פרטיות)",
  retention: "נמחק לפי מדיניות השמירה",
  retention_purge: "מחיקה לפי מדיניות השמירה",
  // CHN-03: the accountant's reads and exports (documents, payments, the ledger)
  accountant_view: "צפייה כרואה חשבון",
  accountant_export: "ייצוא כרואה חשבון",
};

// what an export or another entry was about, when it is not one of the four record types
const SUBJECT_LABELS: Record<string, string> = {
  reports: "דוח",
  // RPT-04: the file of a saved builder report (entity_id is the report)
  custom_reports: "דוח מותאם",
  full_export: "כל נתוני העסק",
  person_erase: "אדם שנמחק",
  lead_retention: "מדיניות שמירה",
  organizations: "העסק",
  products: "מוצרים",
  tasks: "משימות",
  quotes: "הצעות מחיר",
  documents: "מסמכים",
  payments: "תשלומים",
  accountant_access: "מסמכים, תשלומים וכרטסת (רואה חשבון)",
};

export type AccessItem = {
  kind: AccessKind;
  action: string;
  at: string;
  lastAt: string;
  userId: string | null;
  entityType: string | null;
  entityId: string | null;
  views: number | null;
  support: boolean;
  rows: number | null;
};

/** The entry's action in Hebrew; past the hourly cap a view is "more records" without ids. */
export function accessActionLabel(item: Pick<AccessItem, "action">): string {
  if (item.action === "over_cap") return "צפייה ברשומות נוספות (מעבר למכסה השעתית, בלי פירוט)";
  return ACTION_LABELS[item.action] ?? item.action;
}

/** A subject that is not a record of the four types ("דוח", "כל נתוני העסק"), or null. */
export function accessSubjectLabel(entityType: string | null): string | null {
  if (!entityType || isAccessRecordType(entityType)) return null;
  return SUBJECT_LABELS[entityType] ?? null;
}

/** The count next to an entry: how many times it was viewed in the hour, or how many rows were exported. */
export function accessCountText(item: Pick<AccessItem, "kind" | "views" | "rows">): string | null {
  if (item.kind === "view" && item.views !== null && item.views > 1) return `${item.views} פעמים`;
  if (item.kind === "export" && item.rows !== null) return `${item.rows} שורות`;
  if (item.kind === "delete" && item.rows !== null) return `${item.rows} רשומות`;
  return null;
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** One item of public.personal_data_access_log, or null when its shape is not the expected one. */
export function parseAccessItem(value: unknown): AccessItem | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const kind = text(row.kind);
  const action = text(row.action);
  const at = text(row.at);
  if (!kind || !isAccessKind(kind) || !action || !at) return null;
  return {
    kind,
    action,
    at,
    lastAt: text(row.last_at) ?? at,
    userId: text(row.user_id),
    entityType: text(row.entity_type),
    entityId: text(row.entity_id),
    views: num(row.views),
    support: row.support === true,
    rows: num(row.rows),
  };
}

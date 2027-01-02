// API-06 (owner's answer (637) א): the OpenAPI 3.1 document of the public REST API (API-02..API-05), generated from the
// same lists the API itself checks against (src/features/public-api/fields.ts, request.ts, the plan values), never copied
// by hand. Served at /developers/openapi.json and rendered by the public page /developers. Pure: no database, no env, no
// secret; every example value is made up. tests/unit/developers-openapi.test.ts proves it covers exactly the routes,
// objects, fields, parameters and error codes the API has, so it cannot drift.

import {
  API_CREATE_ONLY_FIELDS,
  API_FILTER_FIELDS,
  API_LIST_PARAMS,
  API_MATCH_FIELDS,
  API_MAX_LIMIT,
  API_OBJECT_PATHS,
  API_READ_FIELDS,
  API_SORTS,
  API_WRITE_FIELDS,
  type ApiObject,
  type ApiObjectPath,
} from "@/features/public-api/fields";
import { API_MAX_BODY_BYTES } from "@/features/public-api/request";
import {
  AUTOMATION_STEP_EVENT,
  WEBHOOK_EVENT_LABELS,
  WEBHOOK_EVENTS,
  WEBHOOK_LOG_DAYS,
  WEBHOOK_MAX_TRIES,
  WEBHOOK_PENDING_MAX,
  WEBHOOK_PORTS,
  WEBHOOK_RETRY_MINUTES,
  WEBHOOK_SOURCE_LABELS,
  WEBHOOK_SOURCES,
} from "@/features/webhooks/model";
import { DELIVERY_HEADER, EVENT_HEADER, SIGNATURE_HEADER } from "@/features/webhooks/signature";
import { PLAN_VALUES, SOLD_PLANS, type SoldPlan } from "@/lib/plan-keys";

import { closedListOf } from "./closed-lists";

export type ApiAction = "list" | "get" | "create" | "update" | "delete" | "upsert";
export type HttpMethod = "get" | "post" | "patch" | "delete";

/** The objects that cannot be deleted through the API (none since BACKLOG 17: a note's DELETE deletes it, as in the app). */
const NO_DELETE: readonly ApiObject[] = [];

/** One operation of the API: where it lives, by which method, and what it does. */
export type ApiOperation = { object: ApiObject; path: string; method: HttpMethod; action: ApiAction };

/** Every operation the API serves, object by object, in a fixed order. */
export function apiOperations(): ApiOperation[] {
  const out: ApiOperation[] = [];
  for (const [segment, object] of Object.entries(API_OBJECT_PATHS) as [ApiObjectPath, ApiObject][]) {
    out.push({ object, path: `/${segment}`, method: "get", action: "list" });
    out.push({ object, path: `/${segment}`, method: "post", action: "create" });
    out.push({ object, path: `/${segment}/{id}`, method: "get", action: "get" });
    out.push({ object, path: `/${segment}/{id}`, method: "patch", action: "update" });
    if (!NO_DELETE.includes(object)) out.push({ object, path: `/${segment}/{id}`, method: "delete", action: "delete" });
    if (API_MATCH_FIELDS[object].length > 0) out.push({ object, path: `/${segment}/upsert`, method: "post", action: "upsert" });
  }
  return out;
}

/** Hebrew names of each object (singular, plural), for the page and the spec's tags. */
export const API_OBJECT_NAMES: Record<ApiObject, { one: string; many: string }> = {
  lead: { one: "ליד", many: "לידים" },
  contact: { one: "איש קשר", many: "אנשי קשר" },
  company: { one: "חברה", many: "חברות" },
  deal: { one: "עסקה", many: "עסקאות" },
  task: { one: "משימה", many: "משימות" },
  note: { one: "הערה", many: "הערות" },
  product: { one: "מוצר", many: "מוצרים" },
};

/** What each object's DELETE does (the database's rule: a recycle bin, or a product's archive). */
const DELETE_TEXT: Partial<Record<ApiObject, string>> = {
  product: "מעביר את המוצר לארכיון (למוצרים אין סל מחזור). מוצר בארכיון נשאר קריא.",
  note: "מוחק את ההערה לצמיתות, כמו במערכת (להערות אין סל מחזור). מותר לכותב ההערה ב-24 השעות הראשונות, ולבעלים ומנהלי מערכת תמיד.",
};

/** Notes about an object shown at its section. */
export const API_OBJECT_NOTES: Record<ApiObject, string[]> = {
  lead: ["כשמודול הלידים כבוי בעסק, יצירה ו-upsert נענים 403 module_off. קריאה, שינוי ומחיקה ממשיכים לעבוד."],
  contact: [],
  company: ["כשמודול החברות כבוי בעסק, יצירה ו-upsert נענים 403 module_off.", "upsert לפי tax_id משווה למספר כפי שנשמר (ח.פ. ישראלי נקרא בלי רווחים). אם יותר מחברה אחת מתאימה, התשובה 409 ambiguous_match."],
  deal: [
    "עסקה חדשה בלי pipeline_id נכנסת לתהליך המכירה ברירת המחדל, ובלי stage_id לשלב הפתוח הראשון. הסטטוס נגזר מהשלב.",
    "מעבר שדורש אישור נענה 403 approval_required. את האישור מבקשים במערכת, לא דרך ה-API.",
  ],
  task: ["למשימות אין upsert ואין external_id: שמרו אצלכם את ה-id שה-API מחזיר."],
  note: [
    "הערה שייכת בדיוק לאחד מ-lead_id, contact_id, company_id, deal_id, שנקבע ביצירה ולא משתנה.",
    "הערה מה-API לעולם אינה פרטית, ואסור שתכלול אזכור של משתמש (422 mention_not_allowed).",
    "DELETE מוחק את ההערה לצמיתות (אין סל מחזור): כותב ההערה ב-24 השעות הראשונות, בעלים ומנהלי מערכת תמיד. אחרת התשובה 403 forbidden.",
  ],
  product: ["DELETE מעביר את המוצר לארכיון. מוצר בארכיון נשאר קריא, כי הוא מופיע במסמכים."],
};

/** Short Hebrew descriptions of the fields the page and the spec explain. A field without one is shown by name only. */
const FIELD_TEXT: Record<string, string> = {
  id: "מזהה הרשומה",
  external_id: "המזהה שלכם במערכת החיצונית (ייחודי בעסק)",
  full_name: "שם מלא",
  first_name: "שם פרטי",
  last_name: "שם משפחה",
  name: "שם",
  title: "כותרת",
  email: "דוא\"ל",
  phone: "טלפון כפי שנכתב",
  phone_e164: "הטלפון בתבנית בינלאומית (נקבע בשרת)",
  owner_id: "המשתמש האחראי",
  team_id: "הצוות",
  tag_ids: "מזהי התגיות",
  custom_fields: "שדות מותאמים: אובייקט של מפתח השדה וערכו. בשינוי, המפתחות שנשלחים מתמזגים עם הקיימים",
  source_id: "מקור",
  status_id: "סטטוס הליד",
  status: "סטטוס",
  company_id: "חברה",
  contact_id: "איש קשר",
  lead_id: "ליד",
  deal_id: "עסקה",
  pipeline_id: "תהליך המכירה",
  stage_id: "שלב בתהליך המכירה",
  amount_agorot: "סכום באגורות (שלם)",
  budget_agorot: "תקציב באגורות (שלם)",
  price_agorot: "מחיר באגורות (שלם)",
  recurring_amount_agorot: "סכום חוזר באגורות (שלם)",
  currency: "מטבע (ILS)",
  body: "תוכן ההערה",
  due_at: "מועד יעד",
  created_at: "מועד היצירה",
  updated_at: "מועד העדכון האחרון",
  created_by: "המשתמש שיצר",
  sku: "מק\"ט",
  is_active: "פעיל",
  archived_at: "מועד ההעברה לארכיון",
  tax_id: "ח\"פ / ע\"מ / ת\"ז",
};

/** Made-up sample values (no real person, business or key). */
const SAMPLE_UUIDS = [
  "3f6c2a1e-8b4d-4c2a-9e1f-1a2b3c4d5e01",
  "3f6c2a1e-8b4d-4c2a-9e1f-1a2b3c4d5e02",
  "3f6c2a1e-8b4d-4c2a-9e1f-1a2b3c4d5e03",
];
const SAMPLE_TEXT: Record<string, unknown> = {
  full_name: "ישראל ישראלי",
  first_name: "ישראל",
  last_name: "ישראלי",
  name: "דוגמה בע\"מ",
  title: "לחזור ללקוח",
  email: "name@example.com",
  billing_email: "billing@example.com",
  phone: "050-0000000",
  phone_e164: "+972500000000",
  company_name: "דוגמה בע\"מ",
  job_title: "מנהלת רכש",
  campaign: "spring-sale",
  message: "אשמח לקבל הצעת מחיר",
  body: "דיברנו בטלפון, לשלוח הצעה עד יום חמישי.",
  description: "תיאור לדוגמה",
  city: "תל אביב",
  address_line: "רחוב הדוגמה 1",
  billing_address: "רחוב הדוגמה 1, תל אביב",
  shipping_address: "רחוב הדוגמה 1, תל אביב",
  postal_code: "6100000",
  country: "IL",
  website: "https://example.com",
  external_id: "crm-1001",
  sku: "SKU-1001",
  barcode: "7290000000000",
  tax_id: "000000018",
  currency: "ILS",
  status: "open",
  task_type: "call",
  preferred_channel: "whatsapp",
  preferred_locale: "he",
  gender: "female",
  contact_type: "customer",
  company_type: "customer",
  kind: "product",
  billing: "one_time",
  billing_kind: "monthly",
  vat_kind: "taxable",
  payment_terms: "net",
  punch_validity_unit: "months",
  industry: "שירותים",
  size: "11-50",
  competitor: "מתחרה לדוגמה",
  lost_reason: "מחיר",
  disqualify_reason: "לא רלוונטי",
  outcome: "הלקוח ביקש לחזור בשבוע הבא",
  billing_name: "דוגמה בע\"מ",
};

export type ApiFieldType = "uuid" | "uuid[]" | "integer" | "boolean" | "date-time" | "date" | "object" | "string";

const INTEGER_FIELDS = new Set(["priority", "probability", "payment_days", "duration_minutes", "punch_entries", "punch_validity_count"]);
const DATE_FIELDS = new Set(["birth_date", "snoozed_until"]);
const OBJECT_FIELDS = new Set(["custom_fields", "recurrence"]);
const BOOLEAN_FIELDS = new Set(["price_includes_vat"]);

/** The JSON type of a field, by the database's naming rules (the test checks every field against database.types.ts). */
export function fieldType(field: string): ApiFieldType {
  if (OBJECT_FIELDS.has(field)) return "object";
  if (field.endsWith("_ids")) return "uuid[]";
  if (field === "id" || field === "created_by" || (field.endsWith("_id") && field !== "external_id" && field !== "tax_id")) return "uuid";
  if (field.endsWith("_agorot") || INTEGER_FIELDS.has(field)) return "integer";
  if (field.startsWith("is_") || BOOLEAN_FIELDS.has(field)) return "boolean";
  if (field.endsWith("_at")) return "date-time";
  if (field.endsWith("_date") || DATE_FIELDS.has(field)) return "date";
  return "string";
}

export const FIELD_TYPE_LABELS: Record<ApiFieldType, string> = {
  uuid: "מזהה (uuid)",
  "uuid[]": "רשימת מזהים",
  integer: "מספר שלם",
  boolean: "כן / לא",
  "date-time": "תאריך ושעה (ISO 8601)",
  date: "תאריך (YYYY-MM-DD)",
  object: "אובייקט JSON",
  string: "טקסט",
};

type Schema = Record<string, unknown>;

function fieldSchema(field: string, object: ApiObject): Schema {
  const type = fieldType(field);
  const description = FIELD_TEXT[field];
  // owner (647) ב: a closed list's allowed values (closed-lists.ts; the test compares them with the database)
  const values = closedListOf(object, field);
  if (values) {
    const base: Schema = { type: "string", enum: [...values] };
    return description ? { ...base, description } : base;
  }
  const base: Schema =
    type === "uuid"
      ? { type: "string", format: "uuid" }
      : type === "uuid[]"
        ? { type: "array", items: { type: "string", format: "uuid" } }
        : type === "date-time"
          ? { type: "string", format: "date-time" }
          : type === "date"
            ? { type: "string", format: "date" }
            : { type };
  return description ? { ...base, description } : base;
}

function sampleValue(field: string, index = 0): unknown {
  if (field in SAMPLE_TEXT) return SAMPLE_TEXT[field];
  switch (fieldType(field)) {
    case "uuid":
      return SAMPLE_UUIDS[(index + field.length) % SAMPLE_UUIDS.length];
    case "uuid[]":
      return [SAMPLE_UUIDS[2]];
    case "integer":
      return field.endsWith("_agorot") ? 150000 : field === "probability" ? 50 : 1;
    case "boolean":
      return field === "is_private" ? false : true;
    case "date-time":
      return "2026-01-15T09:30:00Z";
    case "date":
      return "2026-02-01";
    case "object":
      return field === "custom_fields" ? { budget_range: "10-20K" } : null;
    default:
      return "טקסט לדוגמה";
  }
}

/** A made-up record of the object, with every field it answers. */
export function sampleRecord(object: ApiObject): Record<string, unknown> {
  const record: Record<string, unknown> = {};
  API_READ_FIELDS[object].forEach((field, i) => {
    record[field] = field === "id" ? SAMPLE_UUIDS[0] : sampleValue(field, i);
  });
  return record;
}

/** A made-up body to write: a few meaningful fields, never server-only ones. */
export function sampleWriteBody(object: ApiObject, action: "create" | "update" | "upsert"): Record<string, unknown> {
  const pick: Record<ApiObject, string[]> = {
    lead: ["full_name", "phone", "email", "campaign", "external_id"],
    contact: ["first_name", "last_name", "phone", "email", "external_id"],
    company: ["name", "tax_id", "website", "external_id"],
    deal: ["name", "amount_agorot", "contact_id", "expected_close_date", "external_id"],
    task: ["title", "task_type", "due_at", "lead_id"],
    note: ["body", "lead_id"],
    product: ["name", "sku", "price_agorot", "is_active", "external_id"],
  };
  let fields = pick[object].filter((field) => API_WRITE_FIELDS[object].includes(field));
  if (action === "update") {
    fields = fields.filter((field) => !API_CREATE_ONLY_FIELDS[object].includes(field) && field !== "external_id").slice(0, 2);
  }
  const body: Record<string, unknown> = {};
  fields.forEach((field, i) => (body[field] = sampleValue(field, i)));
  return body;
}

/** Every error code the API answers, with its HTTP status and what it means. */
export const API_ERROR_CODES: { code: string; status: number; text: string }[] = [
  { code: "invalid_request", status: 400, text: "הבקשה לא תקינה (פרמטר כפול, ארוך מדי או תאריך לא תקין)." },
  { code: "invalid_json", status: 400, text: "גוף הבקשה אינו JSON תקין." },
  { code: "invalid_body", status: 400, text: "גוף הבקשה חייב להיות אובייקט JSON." },
  { code: "invalid_limit", status: 400, text: `limit הוא מספר בין 1 ל-${API_MAX_LIMIT}.` },
  { code: "invalid_sort", status: 400, text: "ערך sort לא מוכר." },
  { code: "invalid_cursor", status: 400, text: "ה-cursor לא תקין. השתמשו ב-next_cursor כפי שהתקבל." },
  { code: "invalid_filter", status: 400, text: "פרמטר סינון לא מוכר, או ערך שאינו מתאים לו." },
  { code: "invalid_idempotency_key", status: 400, text: "Idempotency-Key הוא 1 עד 255 תווי ASCII נראים." },
  { code: "unauthorized", status: 401, text: "חסר מפתח, או שהמפתח לא תקין, בוטל, פג תוקפו או שהמשתמש שלו כבר לא פעיל." },
  { code: "plan_without_api", status: 403, text: "החבילה של העסק אינה כוללת API." },
  { code: "business_closed", status: 403, text: "העסק סגור, ה-API אינו זמין." },
  { code: "business_read_only", status: 403, text: "העסק במצב קריאה בלבד, אי אפשר לשנות נתונים." },
  { code: "outside_sign_in_hours", status: 403, text: "המשתמש של המפתח מחוץ לשעות הכניסה שהעסק קבע." },
  { code: "object_not_allowed", status: 403, text: "המפתח לא כולל את סוג הרשומה הזה." },
  { code: "read_only_key", status: 403, text: "המפתח מיועד לקריאה בלבד." },
  { code: "forbidden", status: 403, text: "למשתמש של המפתח אין הרשאה לפעולה הזו." },
  { code: "module_off", status: 403, text: "המודול כבוי בעסק (לידים או חברות), ולכן אי אפשר ליצור רשומה." },
  { code: "approval_required", status: 403, text: "השינוי דורש אישור. את האישור מבקשים במערכת." },
  { code: "plan_limit", status: 403, text: "הגעתם למכסה של החבילה." },
  { code: "feature_off", status: 403, text: "החבילה של העסק אינה כוללת את היכולת הזו." },
  { code: "not_found", status: 404, text: "הרשומה לא נמצאה, או שאין למשתמש של המפתח גישה אליה." },
  { code: "unknown_object", status: 404, text: "סוג הרשומה אינו נתמך ב-API." },
  { code: "method_not_allowed", status: 405, text: "הפעולה לא קיימת לסוג הרשומה הזה (למשל upsert של משימה או של הערה)." },
  { code: "conflict", status: 409, text: "ערך שחייב להיות ייחודי כבר קיים (למשל external_id)." },
  { code: "ambiguous_match", status: 409, text: "ב-upsert, יותר מרשומה אחת מתאימה לערך." },
  { code: "idempotency_mismatch", status: 409, text: "ה-Idempotency-Key כבר שימש לבקשה אחרת." },
  { code: "payload_too_large", status: 413, text: `גוף הבקשה גדול מ-${API_MAX_BODY_BYTES / 1024} KB.` },
  { code: "unknown_field", status: 422, text: "שדה לא מוכר, שאי אפשר לכתוב, או שנקבע רק ביצירה." },
  { code: "invalid_value", status: 422, text: "ערך לא תקין לשדה." },
  { code: "match_missing", status: 422, text: "ב-upsert חסר שדה להתאמה (או ש-match_on אינו אחד המותרים)." },
  { code: "mention_not_allowed", status: 422, text: "הערה מה-API לא יכולה לאזכר משתמשים." },
  { code: "rule_violation", status: 422, text: "כלל של העסק דחה את השינוי. ב-hint מופיע הקוד של הכלל." },
  { code: "rate_limited", status: 429, text: "יותר מדי בקשות. נסו שוב אחרי מספר השניות שב-Retry-After." },
  { code: "internal", status: 500, text: "שגיאה אצלנו. נסו שוב מאוחר יותר." },
  { code: "timeout", status: 503, text: "הבקשה ארכה יותר מדי. נסו שוב אחרי Retry-After." },
  { code: "unavailable", status: 503, text: "ה-API אינו זמין כרגע." },
];

/** The plans that include the API, with their request limits (plan keys max_api_requests_per_minute / _per_day). */
export function apiRateLimits(): { plan: SoldPlan; perMinute: number; perDay: number }[] {
  return SOLD_PLANS.filter((plan) => PLAN_VALUES[plan].features.api_access).map((plan) => ({
    plan,
    perMinute: Number(PLAN_VALUES[plan].limits.max_api_requests_per_minute),
    perDay: Number(PLAN_VALUES[plan].limits.max_api_requests_per_day),
  }));
}

export const API_PLAN_NAMES: Record<SoldPlan, string> = { personal: "Personal", basic: "Basic", pro: "Pro", business: "Business" };

/** The placeholder every example uses instead of a key; never a real key. */
export const API_KEY_PLACEHOLDER = "$MEXUZ_API_KEY";
export const API_BASE_PATH = "/api/v1";

const LIST_PARAM_TEXT: Record<(typeof API_LIST_PARAMS)[number], string> = {
  limit: `כמה רשומות בעמוד (1 עד ${API_MAX_LIMIT}).`,
  cursor: "להמשך: next_cursor מהעמוד הקודם, כפי שהתקבל.",
  sort: "סדר: created_at או updated_at, עם מינוס לסדר יורד.",
  created_after: "נוצרו אחרי (ISO 8601).",
  created_before: "נוצרו לפני (ISO 8601).",
  updated_after: "עודכנו אחרי (ISO 8601).",
  updated_before: "עודכנו לפני (ISO 8601).",
};

const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
const schemaName = (object: ApiObject, suffix = "") => `${capital(object)}${suffix}`;
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

function operationId(op: ApiOperation): string {
  return `${op.action}${capital(op.object)}`;
}

function summary(op: ApiOperation): string {
  const names = API_OBJECT_NAMES[op.object];
  switch (op.action) {
    case "list":
      return `רשימת ${names.many}`;
    case "get":
      return `${names.one} אחד`;
    case "create":
      return `יצירת ${names.one}`;
    case "update":
      return `עדכון ${names.one}`;
    case "delete":
      return op.object === "product" ? "העברת מוצר לארכיון" : `מחיקת ${names.one} (לסל המחזור)`;
    case "upsert":
      return `יצירה או עדכון של ${names.one} לפי התאמה`;
  }
}

function description(op: ApiOperation): string {
  switch (op.action) {
    case "list":
      return "מחזיר רק רשומות שהמשתמש של המפתח רשאי לראות, לפי ההרשאות שלו במערכת. כל פרמטר שאינו פרמטר עמוד או סדר הוא סינון לפי שוויון.";
    case "get":
      return "רשומה שהמשתמש של המפתח רשאי לראות. אחרת התשובה 404.";
    case "create":
      return "יוצר רשומה בשם המשתמש של המפתח. שדה שאינו ברשימה נדחה ב-422 unknown_field.";
    case "update":
      return "משנה רק את השדות שנשלחו. שדות מותאמים (custom_fields) מתמזגים עם הקיימים ולא מחליפים אותם.";
    case "delete":
      return DELETE_TEXT[op.object] ?? "מעביר את הרשומה לסל המחזור של המערכת, ממנו אפשר לשחזר אותה.";
    case "upsert":
      return `מחפש רשומה קיימת לפי ${API_MATCH_FIELDS[op.object].join(", ")} (בסדר הזה, או לפי match_on) בין הרשומות שהמשתמש רואה. נמצאה: מעודכנת (200). לא נמצאה: נוצרת (201).`;
  }
}

function errorResponses(op: ApiOperation): Record<string, unknown> {
  const statuses = ["401", "403", "429", "503"];
  if (op.action !== "create" && op.action !== "list") statuses.push("404");
  if (op.action === "list") statuses.push("400");
  if (op.action === "create" || op.action === "update" || op.action === "upsert") statuses.push("400", "409", "413", "422");
  if (op.action === "delete") statuses.push("409");
  const out: Record<string, unknown> = {};
  for (const status of [...new Set(statuses)].sort()) out[status] = { $ref: `#/components/responses/E${status}` };
  return out;
}

function operation(op: ApiOperation): Schema {
  const writes = op.action !== "list" && op.action !== "get";
  const parameters: unknown[] = [];
  if (op.path.endsWith("{id}")) parameters.push({ $ref: "#/components/parameters/Id" });
  if (writes) parameters.push({ $ref: "#/components/parameters/IdempotencyKey" });
  if (op.action === "list") {
    for (const name of API_LIST_PARAMS) parameters.push({ $ref: `#/components/parameters/${name}` });
    for (const field of API_FILTER_FIELDS[op.object]) {
      parameters.push({ name: field, in: "query", required: false, description: "סינון לפי שוויון.", schema: fieldSchema(field, op.object) });
    }
  }
  const record = sampleRecord(op.object);
  const ok = (status: string, text: string, schema: unknown, example: unknown) => ({
    [status]: { description: text, headers: { $ref: "#/components/headers/RateLimit" }, content: { "application/json": { schema, example } } },
  });
  let responses: Record<string, unknown>;
  switch (op.action) {
    case "list":
      responses = ok("200", "עמוד של רשומות", ref(schemaName(op.object, "List")), { data: [record], has_more: false, next_cursor: null });
      break;
    case "get":
      responses = ok("200", "הרשומה", ref(schemaName(op.object, "One")), { data: record });
      break;
    case "create":
      responses = ok("201", "נוצרה", ref(schemaName(op.object, "Result")), { data: record, result: "created" });
      break;
    case "update":
      responses = ok("200", "עודכנה", ref(schemaName(op.object, "Result")), { data: record, result: "updated" });
      break;
    case "delete":
      responses =
        op.object === "product"
          ? ok("200", "הועבר לארכיון", ref(schemaName(op.object, "Result")), { data: { ...record, archived_at: "2026-01-15T09:30:00Z" }, result: "archived" })
          : op.object === "note"
            ? ok("200", "נמחקה", ref("Deleted"), { data: { id: record.id, in_recycle_bin: false }, result: "deleted" })
            : ok("200", "בסל המחזור", ref("Deleted"), { data: { id: record.id, in_recycle_bin: true }, result: "deleted" });
      break;
    case "upsert":
      responses = {
        ...ok("200", "נמצאה ועודכנה", ref(schemaName(op.object, "Result")), { data: record, result: "updated" }),
        ...ok("201", "לא נמצאה ונוצרה", ref(schemaName(op.object, "Result")), { data: record, result: "created" }),
      };
      break;
  }
  const out: Schema = {
    operationId: operationId(op),
    tags: [op.object],
    summary: summary(op),
    description: description(op),
    "x-mexuz-object": op.object,
    "x-mexuz-action": op.action,
    parameters,
    responses: { ...responses, ...errorResponses(op) },
  };
  if (op.action === "create" || op.action === "update" || op.action === "upsert") {
    const body = sampleWriteBody(op.object, op.action);
    if (op.action === "upsert") body.match_on = "external_id";
    const schemaRef = op.action === "update" ? ref(updateSchemaName(op.object)) : op.action === "upsert" ? ref(schemaName(op.object, "Upsert")) : ref(schemaName(op.object, "Create"));
    out.requestBody = { required: true, content: { "application/json": { schema: schemaRef, example: body } } };
  }
  return out;
}

function updateFields(object: ApiObject): string[] {
  return API_WRITE_FIELDS[object].filter((field) => !API_CREATE_ONLY_FIELDS[object].includes(field));
}

function updateSchemaName(object: ApiObject): string {
  return API_CREATE_ONLY_FIELDS[object].length ? schemaName(object, "Update") : schemaName(object, "Create");
}

function objectSchemas(object: ApiObject): Record<string, Schema> {
  const props = (fields: readonly string[]) => Object.fromEntries(fields.map((field) => [field, fieldSchema(field, object)]));
  const out: Record<string, Schema> = {
    [schemaName(object)]: { type: "object", description: `${API_OBJECT_NAMES[object].one}, כפי שה-API מחזיר`, properties: props(API_READ_FIELDS[object]) },
    [schemaName(object, "Create")]: {
      type: "object",
      description: "השדות שאפשר לכתוב. כל שדה אחר נדחה.",
      additionalProperties: false,
      properties: props(API_WRITE_FIELDS[object]),
    },
    [schemaName(object, "One")]: { type: "object", properties: { data: ref(schemaName(object)) } },
    [schemaName(object, "Result")]: {
      type: "object",
      properties: { data: ref(schemaName(object)), result: { type: "string", enum: ["created", "updated", ...(object === "product" ? ["archived"] : [])] } },
    },
    [schemaName(object, "List")]: {
      type: "object",
      properties: {
        data: { type: "array", items: ref(schemaName(object)) },
        has_more: { type: "boolean" },
        next_cursor: { type: ["string", "null"] },
      },
    },
  };
  if (API_CREATE_ONLY_FIELDS[object].length) {
    out[schemaName(object, "Update")] = {
      type: "object",
      description: `השדות שאפשר לשנות. נקבעים רק ביצירה: ${API_CREATE_ONLY_FIELDS[object].join(", ")}.`,
      additionalProperties: false,
      properties: props(updateFields(object)),
    };
  }
  if (API_MATCH_FIELDS[object].length) {
    out[schemaName(object, "Upsert")] = {
      type: "object",
      additionalProperties: false,
      properties: {
        ...props(API_WRITE_FIELDS[object]),
        match_on: { type: "string", enum: [...API_MATCH_FIELDS[object]], description: "לפי איזה שדה להתאים. בלי: הראשון שנשלח, לפי הסדר." },
      },
    };
  }
  return out;
}

/** The headers every webhook request carries (API-04). */
export const WEBHOOK_HEADERS: { name: string; text: string }[] = [
  { name: SIGNATURE_HEADER, text: "t=<שניות יוניקס>,v1=<HMAC-SHA256 בהקסדצימלי, בסוד של היעד, על \"<t>.<הגוף כפי שהתקבל>\">. דחו חתימה שגויה או t ישן מ-5 דקות." },
  { name: EVENT_HEADER, text: "סוג האירוע, כמו type בגוף." },
  { name: DELIVERY_HEADER, text: "מזהה המשלוח, כמו id בגוף. אותו משלוח יכול להגיע יותר מפעם אחת: התעלמו ממזהה שכבר טיפלתם בו." },
];

/** The rules of outgoing webhooks shown on the page and in the spec (the database's and the sender's numbers). */
export function webhookFacts() {
  return {
    events: WEBHOOK_EVENTS.map((event) => ({ event, text: WEBHOOK_EVENT_LABELS[event] })),
    // AUT-09 (owner (779) א): sent only by an automation's "call webhook" step, to the one destination it names
    automationStep: {
      event: AUTOMATION_STEP_EVENT,
      text: "נשלח רק מצעד \"שליחה ל-webhook\" באוטומציה, ליעד שהצעד בוחר (לא צריך לסמן אותו ברשימת האירועים של היעד). data.object ו-data.id הם הרשומה שהאוטומציה רצה עליה, data.source הוא automation, ו-data.automation_id ו-data.run_id הם מזהי האוטומציה וההרצה.",
    },
    sources: WEBHOOK_SOURCES.map((source) => ({ source, text: WEBHOOK_SOURCE_LABELS[source] })),
    retryMinutes: [...WEBHOOK_RETRY_MINUTES],
    maxTries: WEBHOOK_MAX_TRIES,
    pendingMax: WEBHOOK_PENDING_MAX,
    logDays: WEBHOOK_LOG_DAYS,
    ports: [...WEBHOOK_PORTS],
    // = public.webhook_delivery_record's final rule (owner (656) ב)
    finalRule: "תשובת 4xx (חוץ מ-408 ו-429) היא סופית ולא נשלחת שוב.",
  };
}

const SAMPLE_WEBHOOK_BODY = {
  id: "3f6c2a1e-8b4d-4c2a-9e1f-1a2b3c4d5e04",
  type: "lead.updated",
  created_at: "2026-01-15T09:30:00.000Z",
  organization_id: "3f6c2a1e-8b4d-4c2a-9e1f-1a2b3c4d5e05",
  data: { object: "lead", id: "3f6c2a1e-8b4d-4c2a-9e1f-1a2b3c4d5e01", source: "api", api_key_id: "3f6c2a1e-8b4d-4c2a-9e1f-1a2b3c4d5e06" },
};

function webhookSchemas(): Record<string, Schema> {
  return {
    WebhookEvent: {
      type: "object",
      description: "גוף בקשת ה-webhook: מזהים וקודים בלבד. את הרשומה עצמה קוראים דרך ה-API עם מפתח משלכם.",
      required: ["id", "type", "created_at", "organization_id", "data"],
      properties: {
        id: { type: "string", format: "uuid", description: "מזהה המשלוח (גם בכותרת X-Mexuz-Delivery)" },
        type: { type: "string", enum: [...WEBHOOK_EVENTS, AUTOMATION_STEP_EVENT, "webhook.test"] },
        created_at: { type: "string", format: "date-time", description: "מתי קרה השינוי" },
        organization_id: { type: "string", format: "uuid" },
        data: {
          type: ["object", "null"],
          description: "null בשליחת בדיקה",
          required: ["object", "id", "source"],
          properties: {
            object: { type: "string", enum: [...new Set(WEBHOOK_EVENTS.map((event) => event.split(".")[0]))] },
            id: { type: "string", format: "uuid", description: "מזהה הרשומה" },
            source: {
              type: "string",
              enum: [...WEBHOOK_SOURCES],
              description: "מי עשה את השינוי: user (משתמש במערכת), automation (אוטומציה), api (דרך ה-API), system (בלי משתמש, אוטומציה או API: טופס ציבורי, קביעת תור, תהליך של המערכת)",
            },
            api_key_id: {
              type: "string",
              format: "uuid",
              description: "רק כש-source הוא api: מזהה המפתח (לא המפתח עצמו; מופיע בהגדרות, ברשימת מפתחות ה-API), כדי שתוכלו להתעלם משינויים שעשיתם בעצמכם",
            },
            automation_id: {
              type: "string",
              format: "uuid",
              description: `רק באירוע ${AUTOMATION_STEP_EVENT}: מזהה האוטומציה שהצעד שלה שלח את הבקשה`,
            },
            run_id: {
              type: "string",
              format: "uuid",
              description: `רק באירוע ${AUTOMATION_STEP_EVENT}: מזהה ההרצה של האוטומציה`,
            },
          },
        },
      },
    },
  };
}

function webhookOperations(): Record<string, Schema> {
  return Object.fromEntries([
    ...WEBHOOK_EVENTS.map((event) => [
      event,
      {
        post: {
          summary: WEBHOOK_EVENT_LABELS[event],
          description: `נשלח לכתובת שהגדרתם, עם הכותרות ${SIGNATURE_HEADER}, ${EVENT_HEADER} ו-${DELIVERY_HEADER}.`,
          requestBody: {
            required: true,
            content: { "application/json": { schema: ref("WebhookEvent"), example: { ...SAMPLE_WEBHOOK_BODY, type: event, data: { ...SAMPLE_WEBHOOK_BODY.data, object: event.split(".")[0] } } } },
          },
          responses: { "2XX": { description: "התקבל. כל תשובה אחרת נחשבת כישלון." } },
        },
      },
    ]),
    // AUT-09 (owner (779) א): an automation's "call webhook" step
    [
      AUTOMATION_STEP_EVENT,
      {
        post: {
          summary: WEBHOOK_EVENT_LABELS[AUTOMATION_STEP_EVENT],
          description: `נשלח רק מצעד "שליחה ל-webhook" באוטומציה, ליעד שהצעד בוחר, עם הכותרות ${SIGNATURE_HEADER}, ${EVENT_HEADER} ו-${DELIVERY_HEADER}. אותם ניסיונות חוזרים ואותה חתימה כמו בכל אירוע.`,
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: ref("WebhookEvent"),
                example: {
                  ...SAMPLE_WEBHOOK_BODY,
                  type: AUTOMATION_STEP_EVENT,
                  data: {
                    object: "deal",
                    id: "3f6c2a1e-8b4d-4c2a-9e1f-1a2b3c4d5e01",
                    source: "automation",
                    automation_id: "3f6c2a1e-8b4d-4c2a-9e1f-1a2b3c4d5e07",
                    run_id: "3f6c2a1e-8b4d-4c2a-9e1f-1a2b3c4d5e08",
                  },
                },
              },
            },
          },
          responses: { "2XX": { description: "התקבל. כל תשובה אחרת נחשבת כישלון." } },
        },
      },
    ],
  ]);
}

export type OpenApiDocument = {
  openapi: "3.1.0";
  info: Schema;
  servers: { url: string; description: string }[];
  security: Record<string, string[]>[];
  tags: { name: string; description: string }[];
  paths: Record<string, Record<string, Schema>>;
  webhooks: Record<string, Schema>;
  components: Schema & { schemas: Record<string, Schema> };
  "x-mexuz-rate-limits": { plan: SoldPlan; name: string; perMinute: number; perDay: number }[];
  "x-mexuz-error-codes": typeof API_ERROR_CODES;
};

/** The whole document. Deterministic: the same lists give the same JSON. */
export function buildOpenApiDocument(): OpenApiDocument {
  const paths: OpenApiDocument["paths"] = {};
  for (const op of apiOperations()) {
    paths[op.path] ??= {};
    paths[op.path][op.method] = operation(op);
  }
  const schemas: Record<string, Schema> = {
    Error: {
      type: "object",
      required: ["error"],
      properties: {
        error: {
          type: "object",
          required: ["code", "message"],
          properties: {
            code: { type: "string", enum: API_ERROR_CODES.map((e) => e.code) },
            message: { type: "string", description: "הסבר באנגלית, למפתחים" },
            hint: { type: "string", description: "קוד הכלל שדחה את הבקשה, כשיש" },
          },
        },
      },
    },
    Deleted: {
      type: "object",
      properties: {
        data: { type: "object", properties: { id: { type: "string", format: "uuid" }, in_recycle_bin: { type: "boolean", description: "true: הרשומה בסל המחזור; false: הערה שנמחקה לצמיתות" } } },
        result: { type: "string", const: "deleted" },
      },
    },
  };
  for (const object of Object.values(API_OBJECT_PATHS)) Object.assign(schemas, objectSchemas(object));
  Object.assign(schemas, webhookSchemas());

  const listParameters = Object.fromEntries(
    API_LIST_PARAMS.map((name) => [
      name,
      {
        name,
        in: "query",
        required: false,
        description: LIST_PARAM_TEXT[name],
        schema:
          name === "limit"
            ? { type: "integer", minimum: 1, maximum: API_MAX_LIMIT, default: 50 }
            : name === "sort"
              ? { type: "string", enum: [...API_SORTS], default: "-created_at" }
              : name === "cursor"
                ? { type: "string" }
                : { type: "string", format: "date-time" },
      },
    ]),
  );

  const byStatus = new Map<number, string[]>();
  for (const e of API_ERROR_CODES) byStatus.set(e.status, [...(byStatus.get(e.status) ?? []), e.code]);
  const responses = Object.fromEntries(
    [...byStatus.entries()].map(([status, codes]) => [
      `E${status}`,
      {
        description: `שגיאה: ${codes.join(", ")}`,
        ...(status === 429 || status === 503 ? { headers: { "Retry-After": { schema: { type: "integer" }, description: "כמה שניות לחכות" } } } : {}),
        content: { "application/json": { schema: ref("Error"), example: { error: { code: codes[0], message: "…" } } } },
      },
    ]),
  );

  const limits = apiRateLimits();
  return {
    openapi: "3.1.0",
    info: {
      title: "Mexuz API",
      version: "v1",
      description:
        "ממשק REST לחיבור מערכות אחרות לנתוני העסק ב-Mexuz. כל מפתח שייך למשתמש אחד ופועל רק בתוך ההרשאות שלו במערכת. לשרתים בלבד: אין CORS ואין עוגיות.",
    },
    servers: [{ url: API_BASE_PATH, description: "Mexuz" }],
    security: [{ bearerAuth: [] }],
    tags: Object.values(API_OBJECT_PATHS).map((object) => ({ name: object, description: API_OBJECT_NAMES[object].many })),
    paths,
    webhooks: webhookOperations(),
    components: {
      securitySchemes: {
        bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "mxz_live_…", description: "מפתח API מהגדרות העסק, בכותרת Authorization." },
      },
      parameters: {
        Id: { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        IdempotencyKey: {
          name: "Idempotency-Key",
          in: "header",
          required: false,
          description: "1 עד 255 תווי ASCII. אותו מפתח עם אותה בקשה ב-24 השעות הבאות מחזיר את אותה תשובה (עם Idempotent-Replayed: true) בלי לבצע שוב.",
          schema: { type: "string", minLength: 1, maxLength: 255 },
        },
        ...listParameters,
      },
      headers: {
        RateLimit: {
          description: "X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset (לדקה) ו-X-RateLimit-Limit-Day, X-RateLimit-Remaining-Day (ליום)",
          schema: { type: "integer" },
        },
      },
      responses,
      schemas,
    },
    "x-mexuz-rate-limits": limits.map((limit) => ({ ...limit, name: API_PLAN_NAMES[limit.plan] })),
    "x-mexuz-error-codes": API_ERROR_CODES,
  };
}

/** A curl line for an operation, with the placeholder key and made-up values. */
export function curlExample(method: HttpMethod, path: string, body: unknown, base: string, idempotent: boolean): string {
  const parts = [`curl -X ${method.toUpperCase()} "${base}${path}"`, `  -H "Authorization: Bearer ${API_KEY_PLACEHOLDER}"`];
  if (idempotent) parts.push(`  -H "Idempotency-Key: 7d1f-sample-0001"`);
  if (body !== undefined) parts.push(`  -H "Content-Type: application/json"`, `  -d '${JSON.stringify(body)}'`);
  return parts.join(" \\\n");
}

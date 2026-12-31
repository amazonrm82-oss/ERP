// API-01: the business's API keys (migration api_keys; owner (522) ב, (527) ב, API-05). Pure rules shared by the page and
// the actions. The database judges every value again (public.api_key_create).

/** = app.api_key_objects() (tests/unit/api-keys.test.ts reads the migration). */
export const API_KEY_OBJECTS = ["lead", "contact", "company", "deal", "task", "note", "product"] as const;
export type ApiKeyObject = (typeof API_KEY_OBJECTS)[number];

export const API_KEY_OBJECT_LABELS: Record<ApiKeyObject, string> = {
  lead: "לידים",
  contact: "אנשי קשר",
  company: "חברות",
  deal: "עסקאות",
  task: "משימות",
  note: "הערות",
  product: "מוצרים",
};

export const API_KEY_NAME_MAX = 60;
/** = the cap in public.api_key_create (hint api_keys:max). */
export const API_KEYS_LIVE_MAX = 20;

/** Expiry choices, in days; 0 = never. 729 stays within the database's two years in every calendar. */
export const API_KEY_EXPIRY_DAYS = [0, 30, 90, 365, 729] as const;
export const API_KEY_EXPIRY_LABELS: Record<(typeof API_KEY_EXPIRY_DAYS)[number], string> = {
  0: "בלי תאריך תפוגה",
  30: "30 יום",
  90: "90 יום",
  365: "שנה",
  729: "שנתיים",
};

export type ApiKeyState = "active" | "expired" | "revoked";

export type ApiKey = {
  id: string;
  userId: string;
  name: string;
  prefix: string;
  readOnly: boolean;
  objects: ApiKeyObject[];
  expiresAt: string | null;
  revokedAt: string | null;
  revokedReason: string | null;
  lastUsedAt: string | null;
  createdAt: string;
};

export function isApiKeyObject(value: string): value is ApiKeyObject {
  return (API_KEY_OBJECTS as readonly string[]).includes(value);
}

/** The picked objects, each once, in list order; null when none or one is unknown. */
export function readObjects(values: readonly string[]): ApiKeyObject[] | null {
  if (values.length === 0 || !values.every(isApiKeyObject)) return null;
  return API_KEY_OBJECTS.filter((object) => values.includes(object));
}

// control characters, and the direction and zero-width marks of app.document_invisible_class() plus U+FEFF
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\u2028\u2029\ufeff]/;

/** A name of 1..60 characters after trimming, without control characters. */
export function cleanKeyName(raw: unknown): { ok: true; value: string } | { ok: false; message: string } {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (value.length === 0 || value.length > API_KEY_NAME_MAX || INVISIBLE.test(value)) {
    return { ok: false, message: `שם המפתח צריך להיות באורך 1 עד ${API_KEY_NAME_MAX} תווים.` };
  }
  return { ok: true, value };
}

/** The expiry for a choice of days, from now; null = never; undefined = not one of the choices. */
export function expiryFor(days: string, now: Date = new Date()): string | null | undefined {
  const n = Number(days);
  if (!(API_KEY_EXPIRY_DAYS as readonly number[]).includes(n)) return undefined;
  return n === 0 ? null : new Date(now.getTime() + n * 86_400_000).toISOString();
}

export function apiKeyState(key: Pick<ApiKey, "revokedAt" | "expiresAt">, now: Date = new Date()): ApiKeyState {
  if (key.revokedAt) return "revoked";
  if (key.expiresAt && new Date(key.expiresAt).getTime() <= now.getTime()) return "expired";
  return "active";
}

export const REVOKED_REASON_LABELS: Record<string, string> = {
  manual: "בוטל",
  member_inactive: "בוטל אוטומטית: המשתמש הושעה",
  member_viewer: "בוטל אוטומטית: המשתמש הפך למשתמש צפייה",
  // ANS-659: turning sensitive information mode on revokes every live key of the business
  sensitive_mode: "בוטל אוטומטית: העסק עבר למצב מידע רגיש",
  // owner 1118: a two-step verification reset by an admin or support revokes the person's keys
  mfa_reset: "בוטל אוטומטית: האימות הדו-שלבי של המשתמש אופס",
};

/** "קריאה בלבד · לידים, עסקאות" */
export function scopeText(key: Pick<ApiKey, "readOnly" | "objects">): string {
  const access = key.readOnly ? "קריאה בלבד" : "קריאה וכתיבה";
  return `${access} · ${key.objects.map((object) => API_KEY_OBJECT_LABELS[object]).join(", ")}`;
}

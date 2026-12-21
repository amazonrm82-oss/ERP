// API-04 (owner (636) א): outgoing webhooks. The closed lists mirror the migration _outgoing_webhooks.sql
// (app.webhook_event_types(), app.webhook_sources(), app.webhook_retry_delay(), app.webhook_pending_max(), the purge's
// 90 days); tests/unit/webhooks.test.ts reads them.

export const WEBHOOK_EVENTS = [
  "lead.created",
  "lead.updated",
  "lead.deleted",
  "contact.created",
  "contact.updated",
  "contact.deleted",
  "company.created",
  "company.updated",
  "company.deleted",
  "deal.created",
  "deal.updated",
  "deal.deleted",
  "deal.won",
  "task.created",
  "task.updated",
  "task.deleted",
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];
/**
 * AUT-09 (owner (779) א): the event an automation's "call webhook" step sends to the ONE destination it names. A destination
 * never subscribes to it (it is not in WEBHOOK_EVENTS / app.webhook_event_types()); = the constraint
 * webhook_deliveries_event_known of the migration _automation_call_webhook.sql (tests/unit/webhooks.test.ts reads it).
 * Its body's data carries the rule's and the run's ids too (data.automation_id, data.run_id) and source "automation".
 */
export const AUTOMATION_STEP_EVENT = "automation.step";
/** What a delivery line may carry: the events, an automation step, and the settings page's test. */
export type DeliveryEvent = WebhookEvent | typeof AUTOMATION_STEP_EVENT | "webhook.test";

export function isWebhookEvent(value: unknown): value is WebhookEvent {
  return typeof value === "string" && (WEBHOOK_EVENTS as readonly string[]).includes(value);
}

export const WEBHOOK_EVENT_LABELS: Record<DeliveryEvent, string> = {
  "lead.created": "ליד חדש",
  "lead.updated": "ליד עודכן",
  "lead.deleted": "ליד נמחק (לסל המחזור)",
  "contact.created": "איש קשר חדש",
  "contact.updated": "איש קשר עודכן",
  "contact.deleted": "איש קשר נמחק (לסל המחזור)",
  "company.created": "חברה חדשה",
  "company.updated": "חברה עודכנה",
  "company.deleted": "חברה נמחקה (לסל המחזור)",
  "deal.created": "עסקה חדשה",
  "deal.updated": "עסקה עודכנה",
  "deal.deleted": "עסקה נמחקה (לסל המחזור)",
  "deal.won": "עסקה נסגרה בהצלחה",
  "task.created": "משימה חדשה",
  "task.updated": "משימה עודכנה",
  "task.deleted": "משימה נמחקה (לסל המחזור)",
  "automation.step": "צעד באוטומציה",
  "webhook.test": "שליחת בדיקה",
};

/** Who made the change an event carries (owner (650) א, (657) ב); = app.webhook_sources(). Sent as data.source. */
export const WEBHOOK_SOURCES = ["user", "automation", "api", "system"] as const;
export type WebhookSource = (typeof WEBHOOK_SOURCES)[number];

export const WEBHOOK_SOURCE_LABELS: Record<WebhookSource, string> = {
  user: "משתמש",
  automation: "אוטומציה",
  api: "API",
  system: "מערכת",
};

/** At most this many deliveries wait for one destination; beyond it the oldest are dropped (owner (654) ב). */
export const WEBHOOK_PENDING_MAX = 10_000;
/** How long the delivery log is kept (owner (652) ב). */
export const WEBHOOK_LOG_DAYS = 90;
/** The ports a destination may use (owner (655) ב); 443 when none is written. */
export const WEBHOOK_PORTS = [443, 8443] as const;

/** The wait in minutes before try n + 1 after try n failed (n = 1..5); = app.webhook_retry_delay(). 6 tries in all. */
export const WEBHOOK_RETRY_MINUTES = [5, 30, 120, 360, 960] as const;
export const WEBHOOK_MAX_TRIES = WEBHOOK_RETRY_MINUTES.length + 1;
export const WEBHOOKS_MAX = 20;
export const WEBHOOK_NAME_MAX = 60;

export type DeliveryStatus = "queued" | "delivered" | "failed" | "cancelled";

export const DELIVERY_STATUS_LABELS: Record<DeliveryStatus, string> = {
  queued: "ממתין",
  delivered: "נמסר",
  failed: "נכשל",
  cancelled: "בוטל",
};

/** The short codes the worker and the database keep (no address, no body); anything else reads as a general failure. */
export const DELIVERY_ERROR_LABELS: Record<string, string> = {
  http_status: "הכתובת ענתה בשגיאה",
  redirect: "הכתובת ענתה בהפניה (לא עוקבים אחרי הפניות)",
  timeout: "לא התקבלה תשובה תוך 10 שניות",
  dns_failed: "לא מצאנו את הכתובת",
  address_refused: "הכתובת מובילה לרשת פרטית",
  connect_failed: "לא הצלחנו להתחבר לכתובת",
  tls_failed: "בעיה בתעודת האבטחה של הכתובת",
  secret_unreadable: "לא הצלחנו לקרוא את הסוד השמור. כדאי להחליף סוד",
  url_invalid: "הכתובת אינה תקינה",
  dropped: "בוטל: יותר מ-10,000 משלוחים חיכו לכתובת",
  webhook_off: "הכתובת כבויה",
  webhook_gone: "הכתובת נמחקה",
  business_closed: "העסק לא פעיל",
  plan: "החבילה לא כוללת webhooks",
  no_secret: "אין סוד שמור",
  gone: "האירוע כבר טופל",
  job_ended: "המשלוח נעצר בגלל תקלה אצלנו",
  automation_gone: "האוטומציה שהפעילה את המשלוח נמחקה",
  error: "שגיאה",
};

export function deliveryErrorText(code: string | null): string | null {
  if (!code) return null;
  return DELIVERY_ERROR_LABELS[code] ?? DELIVERY_ERROR_LABELS.error;
}

export type Webhook = {
  id: string;
  name: string;
  url: string;
  events: WebhookEvent[];
  isActive: boolean;
  disabledReason: "manual" | "failing" | null;
  disabledAt: string | null;
  failingSince: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  secretHint: string;
  secretSetAt: string;
  createdAt: string;
};

export type WebhookDelivery = {
  id: string;
  webhookId: string;
  eventType: DeliveryEvent;
  recordType: string | null;
  recordId: string | null;
  occurredAt: string;
  status: DeliveryStatus;
  attempts: number;
  lastAttemptAt: string | null;
  nextAttemptAt: string | null;
  lastStatusCode: number | null;
  lastErrorCode: string | null;
  source: WebhookSource | null;
  createdAt: string;
};

/** The events a person ticked, each once, in the list's order; null when none is known. */
export function readEvents(values: readonly string[]): WebhookEvent[] | null {
  const picked = WEBHOOK_EVENTS.filter((event) => values.includes(event));
  return picked.length > 0 ? picked : null;
}

export function cleanWebhookName(value: FormDataEntryValue | null): { ok: true; value: string } | { ok: false; message: string } {
  const name = typeof value === "string" ? value.trim() : "";
  if (name.length === 0 || name.length > WEBHOOK_NAME_MAX || /[\p{Cc}\p{Cf}]/u.test(name)) {
    return { ok: false, message: "השם צריך להיות באורך 1 עד 60 תווים." };
  }
  return { ok: true, value: name };
}

/** RVW-189 / owner (816) ג: why events of the business were not sent (counted per reason, never kept for a later send). */
export type WebhookDropReason = "not_writable" | "no_api_access";
export const WEBHOOK_DROP_DAYS = 7;
export const WEBHOOK_DROP_REASON_LABELS: Record<WebhookDropReason, string> = {
  not_writable: "העסק לא יכול לכתוב כרגע",
  no_api_access: "אין API בחבילה",
};
export type WebhookDropSummary = Record<WebhookDropReason, number>;

/** One line per reason with a count above 0, e.g. "12 אירועים לא נשלחו ב-7 הימים האחרונים: אין API בחבילה". */
export function webhookDropLines(summary: WebhookDropSummary | null): string[] {
  if (!summary) return [];
  return (Object.keys(WEBHOOK_DROP_REASON_LABELS) as WebhookDropReason[])
    .filter((reason) => summary[reason] > 0)
    .map((reason) => {
      const n = summary[reason];
      const head = n === 1 ? "אירוע אחד לא נשלח" : `${n.toLocaleString("he-IL")} אירועים לא נשלחו`;
      return `${head} ב-${WEBHOOK_DROP_DAYS} הימים האחרונים: ${WEBHOOK_DROP_REASON_LABELS[reason]}`;
    });
}

/** The answer of public.webhook_drop_summary: null unless allowed; anything that is not a whole count above 0 reads 0. */
export function parseWebhookDropSummary(data: unknown): WebhookDropSummary | null {
  if (!data || typeof data !== "object" || (data as Record<string, unknown>).allowed !== true) return null;
  const record = data as Record<string, unknown>;
  const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);
  return { not_writable: num(record.not_writable), no_api_access: num(record.no_api_access) };
}

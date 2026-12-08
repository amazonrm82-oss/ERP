// API-04 (owner (636) א): outgoing webhooks. The closed lists mirror the migration _outgoing_webhooks.sql
// (app.webhook_event_types(), app.webhook_retry_delay()); tests/unit/webhooks.test.ts reads it.

export const WEBHOOK_EVENTS = [
  "lead.created",
  "lead.updated",
  "lead.deleted",
  "contact.created",
  "contact.updated",
  "contact.deleted",
  "deal.created",
  "deal.updated",
  "deal.deleted",
  "deal.won",
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];
/** What a delivery line may carry: the events, and the settings page's test. */
export type DeliveryEvent = WebhookEvent | "webhook.test";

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
  "deal.created": "עסקה חדשה",
  "deal.updated": "עסקה עודכנה",
  "deal.deleted": "עסקה נמחקה (לסל המחזור)",
  "deal.won": "עסקה נסגרה בהצלחה",
  "webhook.test": "שליחת בדיקה",
};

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
  webhook_off: "הכתובת כבויה",
  webhook_gone: "הכתובת נמחקה",
  business_closed: "העסק לא פעיל",
  plan: "החבילה לא כוללת webhooks",
  no_secret: "אין סוד שמור",
  gone: "האירוע כבר טופל",
  job_ended: "המשלוח נעצר בגלל תקלה אצלנו",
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

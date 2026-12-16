// SUB-06/07 (owner (780) א, hard rule 5's signed-webhook conditions): the business's clearing provider's recurring-charge
// webhook, one route per provider. Pure: the provider, the token's encryption and binding and the database call come in
// through `deps` (webhook-server.ts gives the service_role one). The provider adapter's signature check runs BEFORE any
// database call; an invalid one answers 401 with no detail, and the body is never logged. A saved card's token is encrypted
// (INT-02) and bound by our server before it reaches the database. Log lines carry codes only.

import { readText } from "@/features/payment-links/webhook";
import type { PaymentProvider, RecurringWebhookEvent } from "@/features/payment-links/providers/types";

import type { StoredRecurringToken } from "./binding";

export type RecurringWebhookDb = { record(provider: string, event: Record<string, unknown>): Promise<unknown> };
export type RecurringWebhookDeps = {
  provider: () => PaymentProvider | null;
  db: () => RecurringWebhookDb | null;
  encrypt: (plain: string, organizationId: string, setupId: string) => string;
  bind: (organizationId: string, setupId: string, token: StoredRecurringToken) => string | null;
  log: (event: string, fields: { status?: string; reason?: string }) => void;
};

const json = (status: number, body: Record<string, unknown>, extra: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store", ...extra } });

/** The event as the database takes it: ids and codes, and a saved card's token as bound ciphertext only. Null = no binding. */
export function recurringEventRow(event: RecurringWebhookEvent, deps: Pick<RecurringWebhookDeps, "encrypt" | "bind">): Record<string, unknown> | null {
  const row: Record<string, unknown> = {
    event_id: event.eventId,
    type: event.type,
    reference: event.reference,
    provider_payment_id: event.providerPaymentId,
    amount_agorot: event.amountAgorot,
    currency: event.currency,
  };
  if (event.saved) {
    // the business the provider was given (review 6); the database keeps the token only for the setup's own business
    if (!event.organizationId) return null;
    row.organization_id = event.organizationId;
    const stored: StoredRecurringToken = {
      ciphertext: deps.encrypt(event.saved.token, event.organizationId, event.reference),
      last4: event.saved.last4,
      exp_month: event.saved.expMonth,
      exp_year: event.saved.expYear,
    };
    const binding = deps.bind(event.organizationId, event.reference, stored);
    if (!binding) return null;
    row.token = { ...stored, binding };
  }
  return row;
}

export async function recurringWebhookRoute(request: Request, providerCode: string, deps: RecurringWebhookDeps): Promise<Response> {
  const provider = deps.provider();
  if (!provider || provider.code !== providerCode) return json(404, { error: "not found" });
  const body = await readText(request);
  if (body === null) return json(413, { error: "too large" });
  let verdict: Awaited<ReturnType<PaymentProvider["verifyRecurringWebhook"]>>;
  try {
    verdict = await provider.verifyRecurringWebhook({ headers: request.headers, body });
  } catch {
    verdict = { ok: false };
  }
  if (!verdict.ok) {
    deps.log("recurring_charge.webhook_refused", { reason: "signature" });
    return json(401, { error: "unauthorized" });
  }
  let row: Record<string, unknown> | null;
  try {
    row = recurringEventRow(verdict.event, deps);
  } catch {
    row = null;
  }
  if (!row) {
    // no secret key or no binding secret: nothing is kept; the provider sends the event again
    deps.log("recurring_charge.webhook_failed", { reason: "no_secret" });
    return json(503, { error: "unavailable" }, { "Retry-After": "60" });
  }
  const db = deps.db();
  if (!db) return json(503, { error: "unavailable" }, { "Retry-After": "60" });
  let answer: unknown;
  try {
    answer = await db.record(provider.code, row);
  } catch {
    deps.log("recurring_charge.webhook_failed", { reason: "database" });
    return json(503, { error: "unavailable" }, { "Retry-After": "60" });
  }
  const status = answer && typeof answer === "object" && !Array.isArray(answer) ? (answer as Record<string, unknown>).status : undefined;
  if (status === "busy") return json(503, { error: "busy" }, { "Retry-After": "60" });
  if (status === "invalid") return json(400, { error: "invalid" });
  if (typeof status !== "string") return json(503, { error: "unavailable" }, { "Retry-After": "60" });
  deps.log("recurring_charge.webhook", { status });
  return json(200, { ok: true });
}

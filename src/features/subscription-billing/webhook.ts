// BIL-03 (owner (419) א, wave 3 use (2) of hard rule 5): the clearing provider's webhook for Mexuz's billing. Pure: the
// provider, the token's encryption and the database call come in through `deps` (webhook-server.ts gives the service_role
// one). The signature is checked BEFORE any database call; an invalid one answers 401 with no detail, and the body is never
// logged. A saved token is encrypted (INT-02) before it reaches the database. Log lines carry codes only.

import type { BillingProvider, BillingWebhookEvent } from "./providers/types";

export const BILLING_WEBHOOK_MAX_BYTES = 64 * 1024;

export type BillingWebhookDb = { record(provider: string, event: Record<string, unknown>): Promise<unknown> };
export type BillingWebhookDeps = {
  provider: () => BillingProvider | null;
  db: () => BillingWebhookDb | null;
  encrypt: (plain: string, tokenRef: string) => string;
  log: (event: string, fields: { status?: string; reason?: string }) => void;
};

const json = (status: number, body: Record<string, unknown>, extra: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store", ...extra } });

async function readText(request: Request): Promise<string | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > BILLING_WEBHOOK_MAX_BYTES) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > BILLING_WEBHOOK_MAX_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    parts.push(value);
  }
  return Buffer.concat(parts).toString("utf8");
}

/** The event as the database takes it: ids and codes, and a saved token as ciphertext only. */
export function billingEventRow(event: BillingWebhookEvent, encrypt: BillingWebhookDeps["encrypt"]): Record<string, unknown> {
  return {
    event_id: event.eventId,
    type: event.type,
    request_id: event.requestId,
    provider_payment_id: event.providerPaymentId,
    amount_agorot: event.amountAgorot,
    currency: event.currency,
    ...(event.saved
      ? {
          token: {
            ciphertext: encrypt(event.saved.token, event.requestId),
            last4: event.saved.last4,
            exp_month: event.saved.expMonth,
            exp_year: event.saved.expYear,
          },
        }
      : {}),
  };
}

export async function billingWebhookRoute(request: Request, providerCode: string, deps: BillingWebhookDeps): Promise<Response> {
  const provider = deps.provider();
  if (!provider || provider.code !== providerCode) return json(404, { error: "not found" });
  const body = await readText(request);
  if (body === null) return json(413, { error: "too large" });
  let verdict: Awaited<ReturnType<BillingProvider["verifyWebhook"]>>;
  try {
    verdict = await provider.verifyWebhook({ headers: request.headers, body });
  } catch {
    verdict = { ok: false };
  }
  if (!verdict.ok) {
    deps.log("billing.webhook_refused", { reason: "signature" });
    return json(401, { error: "unauthorized" });
  }
  let row: Record<string, unknown>;
  try {
    row = billingEventRow(verdict.event, deps.encrypt);
  } catch {
    deps.log("billing.webhook_failed", { reason: "no_secret_key" });
    return json(503, { error: "unavailable" }, { "Retry-After": "60" });
  }
  const db = deps.db();
  if (!db) return json(503, { error: "unavailable" }, { "Retry-After": "60" });
  let answer: unknown;
  try {
    answer = await db.record(provider.code, row);
  } catch {
    deps.log("billing.webhook_failed", { reason: "database" });
    return json(503, { error: "unavailable" }, { "Retry-After": "60" });
  }
  const status = answer && typeof answer === "object" && !Array.isArray(answer) ? (answer as Record<string, unknown>).status : undefined;
  if (status === "busy") return json(503, { error: "busy" }, { "Retry-After": "60" });
  if (status === "invalid") return json(400, { error: "invalid" });
  if (typeof status !== "string") return json(503, { error: "unavailable" }, { "Retry-After": "60" });
  deps.log("billing.webhook", { status });
  return json(200, { ok: true });
}

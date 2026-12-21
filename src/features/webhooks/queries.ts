import "server-only";

import { must } from "@/lib/db-read";
import { serverLog } from "@/lib/log-server";
import { createClient } from "@/lib/supabase/server";

import { AUTOMATION_STEP_EVENT, isWebhookEvent, WEBHOOK_SOURCES, type DeliveryEvent, type DeliveryStatus, type Webhook, type WebhookDelivery, type WebhookDropSummary, type WebhookSource, parseWebhookDropSummary } from "./model";

/** API-04: the business's webhooks (owners and admins read them; anyone else gets none, RLS), oldest first. */
export async function listWebhooks(orgId: string): Promise<Webhook[]> {
  const supabase = await createClient();
  const rows =
    must(
      await supabase
        .from("webhooks")
        .select("id, name, url, events, is_active, disabled_at, disabled_reason, failing_since, last_success_at, last_failure_at, secret_hint, secret_set_at, created_at")
        .eq("organization_id", orgId)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .limit(50),
      "webhooks",
    ) ?? [];
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    url: row.url,
    events: row.events.filter(isWebhookEvent),
    isActive: row.is_active,
    disabledReason: row.disabled_reason === "manual" || row.disabled_reason === "failing" ? row.disabled_reason : null,
    disabledAt: row.disabled_at,
    failingSince: row.failing_since,
    lastSuccessAt: row.last_success_at,
    lastFailureAt: row.last_failure_at,
    secretHint: row.secret_hint,
    secretSetAt: row.secret_set_at,
    createdAt: row.created_at,
  }));
}

const STATUSES: readonly DeliveryStatus[] = ["queued", "delivered", "failed", "cancelled"];

/** API-04: the newest delivery lines of the business (ids and codes only), at most 100. */
export async function listWebhookDeliveries(orgId: string, webhookId?: string): Promise<WebhookDelivery[]> {
  const supabase = await createClient();
  let query = supabase
    .from("webhook_deliveries")
    .select("id, webhook_id, event_type, record_type, record_id, occurred_at, status, attempts, last_attempt_at, next_attempt_at, last_status_code, last_error_code, source, created_at")
    .eq("organization_id", orgId);
  if (webhookId) query = query.eq("webhook_id", webhookId);
  const rows = must(await query.order("created_at", { ascending: false }).order("id", { ascending: true }).limit(100), "webhook deliveries") ?? [];
  return rows.map((row) => ({
    id: row.id,
    webhookId: row.webhook_id,
    eventType: (row.event_type === "webhook.test" || row.event_type === AUTOMATION_STEP_EVENT || isWebhookEvent(row.event_type) ? row.event_type : "webhook.test") as DeliveryEvent,
    recordType: row.record_type,
    recordId: row.record_id,
    occurredAt: row.occurred_at,
    status: (STATUSES as readonly string[]).includes(row.status) ? (row.status as DeliveryStatus) : "failed",
    attempts: row.attempts,
    lastAttemptAt: row.last_attempt_at,
    nextAttemptAt: row.next_attempt_at,
    lastStatusCode: row.last_status_code,
    lastErrorCode: row.last_error_code,
    source: (WEBHOOK_SOURCES as readonly string[]).includes(row.source ?? "") ? (row.source as WebhookSource) : null,
    createdAt: row.created_at,
  }));
}

/**
 * RVW-189 / owner (816) ג: counts of events not sent in the last 7 days, per reason (owners and admins; null otherwise). A
 * failed read (a timeout, or code deployed before the migration) only hides the card: one redacted log line, never a broken page.
 */
export async function getWebhookDropSummary(orgId: string): Promise<WebhookDropSummary | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("webhook_drop_summary", { p_org: orgId });
  if (error) {
    await serverLog("warn", "webhooks.drop_summary_failed", { org_id: orgId, code: error.code ?? "unknown" });
    return null;
  }
  return parseWebhookDropSummary(data);
}

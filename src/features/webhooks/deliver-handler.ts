// API-04 (owner (636) א): the OPS-04 handler of webhook.deliver. Pure of the database and the network: it gets the two
// service_role functions (public.webhook_delivery_claim / public.webhook_delivery_record, on the job's live lease), the
// secret opener and the sender. The claim answers what to send (or that it is no longer due: the job is ended there); the
// record call ends the job itself (delivered, a retry queued uncounted, or failed), so the handler reports "ended".

import type { ClaimedJob, JobHandler } from "@/features/jobs/registry";

import { DELIVERY_HEADER, EVENT_HEADER, SIGNATURE_HEADER, signatureHeader } from "./signature";
import { AUTOMATION_STEP_EVENT, WEBHOOK_EVENTS, WEBHOOK_SOURCES, type WebhookSource } from "./model";
import type { SendInput, SendResult } from "./send";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// the closed list of what a delivery line may carry (= the constraint webhook_deliveries_event_known), never a pattern
const EVENTS: readonly string[] = [...WEBHOOK_EVENTS, AUTOMATION_STEP_EVENT, "webhook.test"];
const RECORD_TYPES: readonly string[] = ["lead", "contact", "company", "deal", "task"];
const SOURCES: readonly string[] = WEBHOOK_SOURCES;

export type DeliveryClaim =
  | {
      status: "send";
      deliveryId: string;
      webhookId: string;
      organizationId: string;
      url: string;
      secret: string;
      eventType: string;
      recordType: string | null;
      recordId: string | null;
      // owner (650) א: who made the change (null on a test), and the API key's id when it came through the API
      source: WebhookSource | null;
      apiKeyId: string | null;
      // AUT-09: the rule and the run of an automation step (null for every other event)
      automationId: string | null;
      runId: string | null;
      occurredAt: string;
      attempt: number;
    }
  | { status: "cancelled" }
  // the destination has a try in flight or a delivery waiting its retry: the database handed the job back
  | { status: "busy" }
  | { refused: string };

export function parseDeliveryClaim(data: unknown): DeliveryClaim | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const r = data as Record<string, unknown>;
  if (typeof r.refused === "string") return /^[a-z_]{1,40}$/.test(r.refused) ? { refused: r.refused } : null;
  if (r.status === "cancelled") return { status: "cancelled" };
  if (r.status === "busy") return { status: "busy" };
  if (r.status !== "send") return null;
  const id = (v: unknown) => (typeof v === "string" && UUID.test(v) ? v : null);
  const deliveryId = id(r.delivery_id);
  const webhookId = id(r.webhook_id);
  const organizationId = id(r.organization_id);
  if (!deliveryId || !webhookId || !organizationId) return null;
  if (typeof r.url !== "string" || typeof r.secret !== "string" || typeof r.event_type !== "string" || !EVENTS.includes(r.event_type)) return null;
  if (typeof r.occurred_at !== "string" || typeof r.attempt !== "number") return null;
  const recordType = r.record_type === null || r.record_type === undefined ? null : typeof r.record_type === "string" ? r.record_type : undefined;
  const recordId = r.record_id === null || r.record_id === undefined ? null : id(r.record_id) ?? undefined;
  if (recordType === undefined || recordId === undefined) return null;
  const source = r.source === null || r.source === undefined ? null : typeof r.source === "string" && SOURCES.includes(r.source) ? (r.source as WebhookSource) : undefined;
  const apiKeyId = r.api_key_id === null || r.api_key_id === undefined ? null : id(r.api_key_id) ?? undefined;
  if (source === undefined || apiKeyId === undefined) return null;
  // a record event always names its source; a key only on an API change (cleared if the key's row is ever removed); a test
  // names neither
  if ((recordId === null) !== (source === null) || (apiKeyId !== null && source !== "api")) return null;
  const automationId = r.automation_id === null || r.automation_id === undefined ? null : id(r.automation_id) ?? undefined;
  const runId = r.run_id === null || r.run_id === undefined ? null : id(r.run_id) ?? undefined;
  if (automationId === undefined || runId === undefined) return null;
  // AUT-09: an automation step names its rule and run, from an automation, on a record of the closed list; no other event
  // names them
  if (r.event_type === AUTOMATION_STEP_EVENT) {
    if (!automationId || !runId || source !== "automation" || !recordType || !RECORD_TYPES.includes(recordType)) return null;
  } else if (automationId !== null || runId !== null) {
    return null;
  }
  return {
    status: "send",
    deliveryId,
    webhookId,
    organizationId,
    url: r.url,
    secret: r.secret,
    eventType: r.event_type,
    recordType,
    recordId,
    source,
    apiKeyId,
    automationId,
    runId,
    occurredAt: r.occurred_at,
    attempt: r.attempt,
  };
}

/**
 * The body sent: ids and codes only ("thin"); the receiver reads the record through the API with its own key.
 * data.source = user | automation | api | system, and data.api_key_id (the key's id, never the token) only for api
 * (owner (650) א, (657) ב); an automation step (AUT-09) adds data.automation_id and data.run_id.
 */
export function deliveryBody(claim: Extract<DeliveryClaim, { status: "send" }>): string {
  return JSON.stringify({
    id: claim.deliveryId,
    type: claim.eventType,
    created_at: claim.occurredAt,
    organization_id: claim.organizationId,
    data:
      claim.recordType && claim.recordId
        ? {
            object: claim.recordType,
            id: claim.recordId,
            source: claim.source ?? "user",
            ...(claim.source === "api" && claim.apiKeyId ? { api_key_id: claim.apiKeyId } : {}),
            // AUT-09: the rule and the run of an automation step (ids only)
            ...(claim.eventType === AUTOMATION_STEP_EVENT && claim.automationId && claim.runId
              ? { automation_id: claim.automationId, run_id: claim.runId }
              : {}),
          }
        : null,
  });
}

export type RecordAnswer = { status: "delivered" | "retry" | "failed" } | { refused: string };

export function parseRecordAnswer(data: unknown): RecordAnswer | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const r = data as Record<string, unknown>;
  if (typeof r.refused === "string") return { refused: r.refused };
  if (r.status === "delivered" || r.status === "retry" || r.status === "failed") return { status: r.status };
  return null;
}

export type DeliverDeps = {
  claim: (job: ClaimedJob) => Promise<unknown>;
  record: (job: ClaimedJob, outcome: SendResult) => Promise<unknown>;
  openSecret: (envelope: string, organizationId: string, webhookId: string) => string;
  send: (input: SendInput) => Promise<SendResult>;
  nowSeconds?: () => number;
};

export function createWebhookDeliverHandler(deps: DeliverDeps): JobHandler {
  const nowSeconds = deps.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  return async (job) => {
    const claim = parseDeliveryClaim(await deps.claim(job));
    if (!claim) return { status: "failed", error: "claim answered an unexpected shape" };
    if ("refused" in claim) return { status: "failed", error: `refused ${claim.refused}` };
    if (claim.status === "cancelled") return { status: "ended", reason: "cancelled" };
    if (claim.status === "busy") return { status: "ended", reason: "busy" };

    let outcome: SendResult;
    let secret: string | null = null;
    try {
      secret = deps.openSecret(claim.secret, claim.organizationId, claim.webhookId);
    } catch {
      secret = null;
    }
    if (secret === null) {
      outcome = { ok: false, status: null, code: "secret_unreadable" };
    } else {
      const body = deliveryBody(claim);
      outcome = await deps.send({
        url: claim.url,
        body,
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "Mexuz-Webhooks/1.0",
          [EVENT_HEADER]: claim.eventType,
          [DELIVERY_HEADER]: claim.deliveryId,
          [SIGNATURE_HEADER]: signatureHeader(secret, nowSeconds(), body),
        },
      });
    }
    const answer = parseRecordAnswer(await deps.record(job, outcome));
    if (!answer) return { status: "failed", error: "record answered an unexpected shape" };
    if ("refused" in answer) return { status: "failed", error: `refused ${answer.refused}` };
    return { status: "ended", reason: answer.status };
  };
}

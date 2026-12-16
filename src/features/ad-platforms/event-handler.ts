// ADS-02 .. ADS-05 (owner (781) א; CLAUDE.md hard rule 5): the OPS-04 handler of ads.event, one conversion event to Meta or
// Google. Pure of the database: it gets the two service_role calls (public.ad_event_claim and public.ad_event_record, on the
// job's live lease), the token opener (INT-02, in memory) and the provider. Every rule lives in the database (the business,
// the plan key, the switch, the mapping, the record, its identifier, consent, the connection). The token, the hashes and the
// identifier are never logged, kept or returned.

import type { ClaimedJob, JobHandler } from "@/features/jobs/registry";

import type { AdErrorCode, AdEvent, AdPlatform, AdsProvider, AdSendResult } from "./providers/types";
import { ADS_PROVIDER_TIMEOUT_MS, withAbortTimeout } from "./timeout";

export type AdEventClaim = Omit<AdEvent, "accountId" | "currency"> & { integrationId: string; accountId: string; secret: string };
export type AdEventClaimAnswer = AdEventClaim | { refused: string };
export type AdRecordInput = { outcome: "sent" } | { outcome: "failed"; code: string } | { outcome: "retry" };
export type AdRecordAnswer = { status: "sent" | "retry" | "finished" | "done" } | { status: "failed"; code: string } | { refused: string };

const CODE = /^[a-z_]{1,40}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const ACCOUNT = /^[0-9]{1,40}$/;
const EVENT_NAME = /^[A-Za-z][A-Za-z0-9 _-]{0,39}$/;

const isPlatform = (value: unknown): value is AdPlatform => value === "meta" || value === "google";
const nullableHash = (value: unknown) => value === null || (typeof value === "string" && HEX64.test(value));

export function parseAdEventClaim(data: unknown): AdEventClaimAnswer | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const r = data as Record<string, unknown>;
  if (typeof r.refused === "string") return CODE.test(r.refused) ? { refused: r.refused } : null;
  const { event_id, platform, event_name, event_time, identifier, email_sha256, phone_sha256, value_agorot, stage, integration_id, external_id, secret } = r;
  if (
    typeof event_id !== "string" ||
    !UUID.test(event_id) ||
    !isPlatform(platform) ||
    typeof event_name !== "string" ||
    !EVENT_NAME.test(event_name) ||
    typeof event_time !== "number" ||
    !Number.isSafeInteger(event_time) ||
    typeof identifier !== "string" ||
    identifier.length < 1 ||
    identifier.length > 500 ||
    !nullableHash(email_sha256) ||
    !nullableHash(phone_sha256) ||
    !(value_agorot === null || (typeof value_agorot === "number" && Number.isSafeInteger(value_agorot) && value_agorot >= 0)) ||
    !(stage === null || (typeof stage === "string" && stage.length <= 100)) ||
    typeof integration_id !== "string" ||
    !UUID.test(integration_id) ||
    typeof external_id !== "string" ||
    !ACCOUNT.test(external_id) ||
    typeof secret !== "string"
  ) {
    return null;
  }
  return {
    eventId: event_id,
    platform,
    eventName: event_name,
    eventTime: event_time,
    identifier,
    emailSha256: email_sha256 as string | null,
    phoneSha256: phone_sha256 as string | null,
    valueAgorot: value_agorot as number | null,
    stage: stage as string | null,
    integrationId: integration_id,
    accountId: external_id,
    secret,
  };
}

export function parseAdRecorded(data: unknown): AdRecordAnswer | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const r = data as Record<string, unknown>;
  if (typeof r.refused === "string") return CODE.test(r.refused) ? { refused: r.refused } : null;
  if (r.status === "failed") return typeof r.code === "string" && CODE.test(r.code) ? { status: "failed", code: r.code } : null;
  if (r.status === "sent" || r.status === "retry" || r.status === "finished" || r.status === "done") return { status: r.status };
  return null;
}

/** What a provider's answer means: a final failure keeps its code; a busy or rate-limited platform is tried again. */
export function adOutcome(result: { ok: true } | { ok: false; code: AdErrorCode } | null): AdRecordInput {
  if (result === null) return { outcome: "retry" };
  if (result.ok) return { outcome: "sent" };
  if (result.code === "unavailable" || result.code === "rate_limited") return { outcome: "retry" };
  return { outcome: "failed", code: result.code };
}

/** What the record's answer means for the job: ended = done; try again = a failed try; anything else = a failed try. */
export async function finishAd(record: () => Promise<unknown>) {
  const answer = parseAdRecorded(await record());
  if (!answer) return { status: "failed" as const, error: "record answered an unexpected shape" };
  if ("refused" in answer) return { status: "failed" as const, error: `refused ${answer.refused}` };
  if (answer.status === "retry") return { status: "failed" as const, error: "platform not reached yet" };
  return { status: "done" as const };
}

export function createAdEventHandler(deps: {
  provider: AdsProvider;
  claim: (job: ClaimedJob) => Promise<unknown>;
  record: (job: ClaimedJob, input: AdRecordInput) => Promise<unknown>;
  openToken: (sealed: { secret: string; integrationId: string; externalId: string }, organizationId: string) => string | null;
  timeoutMs?: number;
}): JobHandler {
  return async (job) => {
    const claimed = parseAdEventClaim(await deps.claim(job));
    if (!claimed) return { status: "failed", error: "claim answered an unexpected shape" };
    if ("refused" in claimed) {
      // a lease that ran out: the queue hands the job out again; every other refusal already ended the event
      if (claimed.refused === "stale") return { status: "failed", error: "stale lease" };
      return { status: "done" };
    }
    const token = deps.openToken({ secret: claimed.secret, integrationId: claimed.integrationId, externalId: claimed.accountId }, job.organization_id);
    if (token === null) return finishAd(() => deps.record(job, { outcome: "failed", code: "secret_unreadable" }));
    const event: AdEvent = {
      platform: claimed.platform,
      accountId: claimed.accountId,
      eventId: claimed.eventId,
      eventName: claimed.eventName,
      eventTime: claimed.eventTime,
      identifier: claimed.identifier,
      emailSha256: claimed.emailSha256,
      phoneSha256: claimed.phoneSha256,
      valueAgorot: claimed.valueAgorot,
      currency: "ILS",
      stage: claimed.stage,
    };
    let result: AdSendResult | null;
    try {
      result = await withAbortTimeout((signal) => deps.provider.sendEvent(event, token, signal), deps.timeoutMs ?? ADS_PROVIDER_TIMEOUT_MS);
    } catch {
      result = { ok: false, code: "unavailable" };
    }
    return finishAd(() => deps.record(job, adOutcome(result)));
  };
}

// ADS-04 (owner (781) א; CLAUDE.md hard rule 5): the OPS-04 handler of ads.spend, one day's spend of a connected ad account.
// Pure of the database: public.ad_spend_claim and public.ad_spend_record (service_role, the job's live lease), the token
// opener (INT-02) and the provider. The record judges every row again (shape, at most 1,000 campaigns) before it keeps it.

import type { ClaimedJob, JobHandler } from "@/features/jobs/registry";

import { adOutcome, finishAd } from "./event-handler";
import type { AdPlatform, AdsProvider, AdSpendResult, AdSpendRow } from "./providers/types";
import { ADS_PROVIDER_TIMEOUT_MS, withAbortTimeout } from "./timeout";

export type AdSpendClaim = { pullId: string; platform: AdPlatform; day: string; integrationId: string; accountId: string; secret: string };
export type AdSpendClaimAnswer = AdSpendClaim | { refused: string };
export type AdSpendRecordInput = { outcome: "pulled"; rows: AdSpendRow[] } | { outcome: "failed"; code: string } | { outcome: "retry" };

const CODE = /^[a-z_]{1,40}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function parseAdSpendClaim(data: unknown): AdSpendClaimAnswer | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const r = data as Record<string, unknown>;
  if (typeof r.refused === "string") return CODE.test(r.refused) ? { refused: r.refused } : null;
  const { pull_id, platform, day, integration_id, external_id, secret } = r;
  if (
    typeof pull_id !== "string" ||
    !UUID.test(pull_id) ||
    (platform !== "meta" && platform !== "google") ||
    typeof day !== "string" ||
    !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(day) ||
    typeof integration_id !== "string" ||
    !UUID.test(integration_id) ||
    typeof external_id !== "string" ||
    !/^[0-9]{1,40}$/.test(external_id) ||
    typeof secret !== "string"
  ) {
    return null;
  }
  return { pullId: pull_id, platform, day, integrationId: integration_id, accountId: external_id, secret };
}

/** The rows as the database takes them ({campaign_ref, campaign_name, cost_agorot}); the record judges them again. */
export function spendRowsPayload(rows: AdSpendRow[]) {
  return rows.map((row) => ({ campaign_ref: row.campaignRef, campaign_name: row.campaignName, cost_agorot: row.costAgorot }));
}

export function createAdSpendHandler(deps: {
  provider: AdsProvider;
  claim: (job: ClaimedJob) => Promise<unknown>;
  record: (job: ClaimedJob, input: AdSpendRecordInput) => Promise<unknown>;
  openToken: (sealed: { secret: string; integrationId: string; externalId: string }, organizationId: string) => string | null;
  timeoutMs?: number;
}): JobHandler {
  return async (job) => {
    const claimed = parseAdSpendClaim(await deps.claim(job));
    if (!claimed) return { status: "failed", error: "claim answered an unexpected shape" };
    if ("refused" in claimed) {
      if (claimed.refused === "stale") return { status: "failed", error: "stale lease" };
      return { status: "done" };
    }
    const token = deps.openToken({ secret: claimed.secret, integrationId: claimed.integrationId, externalId: claimed.accountId }, job.organization_id);
    if (token === null) return finishAd(() => deps.record(job, { outcome: "failed", code: "secret_unreadable" }));
    let result: AdSpendResult | null;
    try {
      result = await withAbortTimeout(
        (signal) => deps.provider.pullSpend({ platform: claimed.platform, accountId: claimed.accountId, day: claimed.day }, token, signal),
        deps.timeoutMs ?? ADS_PROVIDER_TIMEOUT_MS,
      );
    } catch {
      result = { ok: false, code: "unavailable" };
    }
    if (result !== null && result.ok) {
      const rows = result.rows;
      return finishAd(() => deps.record(job, { outcome: "pulled", rows }));
    }
    const outcome = adOutcome(result);
    return finishAd(() => deps.record(job, outcome.outcome === "sent" ? { outcome: "retry" } : outcome));
  };
}

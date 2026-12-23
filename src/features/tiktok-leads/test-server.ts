import "server-only";

import { decryptSecret, SecretError } from "@/features/integrations/crypto";
import { secretKeyring } from "@/features/integrations/keys-server";
import { withTimeout } from "@/features/meta-leads/timeout";
import { createServiceClient } from "@/lib/supabase/service";

import { tiktokLeadsProvider } from "./provider/select";
import type { TiktokErrorCode } from "./provider/types";
import type { TiktokTestOutcome } from "./test-messages";

/**
 * CAP-13 (owner, 23 December 2026, answer (835) ב; CLAUDE.md hard rule 5, INT-01's pattern): "בדיקת חיבור" of a TikTok
 * connection with its STORED token. Called only by testTiktokConnectionAction, AFTER the person's own session was checked
 * (an active owner or admin of the business who reads the connection under RLS). With the service key it calls only
 * public.tiktok_test_claim() (the person checked again; 5 tests per connection in 10 minutes; this connection's ciphertext
 * and advertiser id only) and public.tiktok_test_finish() (writes only verified_at / last_error_code and one log line, under
 * the advertiser ownership rule). The token is decrypted in memory for one checkAdvertiser call within PROVIDER_TIMEOUT_MS,
 * and never logged, stored or returned.
 */

export type TiktokTestResult = { outcome: TiktokTestOutcome; retrySeconds?: number };

type Claim = { lease?: unknown; advertiser_id?: unknown; ciphertext?: unknown; refused?: unknown; retry_seconds?: unknown };

const REFUSALS = new Set(["not_found", "read_only", "feature", "closed", "no_secret", "rate"]);
const FINISHED = new Set<TiktokTestOutcome>([
  "ok",
  "page_taken",
  "token_invalid",
  "not_found",
  "provider_unavailable",
  "rate_limited",
  "secret_unreadable",
  "changed",
  "closed",
  "expired",
  "busy",
  "error",
]);

export async function runTiktokConnectionTest(orgId: string, integrationId: string, userId: string): Promise<TiktokTestResult> {
  const provider = tiktokLeadsProvider();
  if (!provider) return { outcome: "no_provider" };
  const keys = secretKeyring();
  if (keys.length === 0) return { outcome: "no_key" };
  const supabase = createServiceClient();
  if (!supabase) return { outcome: "error" };

  const claimed = await supabase.rpc("tiktok_test_claim", { p_org: orgId, p_integration: integrationId, p_user: userId });
  if (claimed.error || !claimed.data || typeof claimed.data !== "object" || Array.isArray(claimed.data)) return { outcome: "error" };
  const claim = claimed.data as Claim;
  if (typeof claim.refused === "string") {
    if (!REFUSALS.has(claim.refused)) return { outcome: "error" };
    const retry = typeof claim.retry_seconds === "number" ? claim.retry_seconds : undefined;
    return { outcome: `refused_${claim.refused}` as TiktokTestOutcome, retrySeconds: retry };
  }
  if (typeof claim.lease !== "string" || typeof claim.advertiser_id !== "string" || typeof claim.ciphertext !== "string") {
    return { outcome: "error" };
  }

  let result: "ok" | TiktokErrorCode | "secret_unreadable";
  try {
    const token = decryptSecret(claim.ciphertext, keys, { organizationId: orgId, integrationId, externalId: claim.advertiser_id });
    const check = await withTimeout(provider.checkAdvertiser(claim.advertiser_id, token), { ok: false as const, code: "provider_unavailable" as const });
    result = check.ok ? "ok" : check.code;
  } catch (error) {
    // never the value: only that the stored envelope did not open with this deployment's keys
    result = error instanceof SecretError ? "secret_unreadable" : "provider_unavailable";
  }

  const finished = await supabase.rpc("tiktok_test_finish", { p_org: orgId, p_integration: integrationId, p_lease: claim.lease, p_result: result });
  if (finished.error || typeof finished.data !== "string") return { outcome: "error" };
  const outcome = finished.data as TiktokTestOutcome;
  return { outcome: FINISHED.has(outcome) ? outcome : "error" };
}

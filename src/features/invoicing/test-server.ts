import "server-only";

import { randomUUID } from "node:crypto";

import { secretKeyring } from "@/features/integrations/keys-server";
import { zoneDate } from "@/lib/format";
import { createServiceClient } from "@/lib/supabase/service";

import { probeSandboxAllowed, runMorningProbeSteps, type ProbeReport } from "./probe/morning-probe";
import { forgetMorningToken, type MorningInvoiceProvider } from "./providers/morning";
import { morningFromCredentials } from "./providers/source-server";

/**
 * DOC-06 "בדיקת חיבור" for Morning with the STORED key (owner (481) ב, 23 November 2026; a new approved service-key use, the
 * pattern of INT-01's src/features/integrations/test-server.ts). Called only by testMorningConnectionAction, AFTER the
 * person's own session was checked (an active owner or admin of the business who reads its invoicing settings under RLS).
 * With the service key it calls only public.invoice_provider_test_claim() (the person checked again there; 5 tests per
 * business in 10 minutes; that business's envelope, account ref and environment only, with a 60-second lease) and
 * public.invoice_provider_test_finish() (writes only verified_at, through the binding rule, and last_error_code). The key is
 * decrypted in memory for one check against Morning (a token and /businesses/me, compared with the stored account ref) and
 * never logged, stored or returned; nothing of Morning's answer is kept but a code.
 *
 * TEMP-DOC06-PROBE (owner (500) א): runMorningSandboxProbe, the platform owner's sandbox probe, goes through the SAME claim,
 * lease and finish (no other function, no new service-key use) and is called only by morningProbeAction
 * (src/features/invoicing/probe/probe-actions.ts) after the platform owner's session was checked (aal2, by the database).
 * Remove it after DOC-06 sandbox checks are verified.
 */

export type MorningTestOutcome =
  | { ok: true }
  | { ok: false; code: string; retrySeconds?: number };

type Claim = {
  lease?: unknown;
  organization_id?: unknown;
  envelope?: unknown;
  account_ref?: unknown;
  environment?: unknown;
  refused?: unknown;
  retry_seconds?: unknown;
};

const REFUSALS = new Set(["not_found", "read_only", "feature", "switched_off", "not_connected", "no_secret", "rate"]);
const TEST_TIMEOUT_MS = 10_000;
/** TEMP-DOC06-PROBE: the probe's steps, counted from the end of the key check (whose code is recorded within the lease). */
const PROBE_TIMEOUT_MS = 50_000;
/** TEMP-DOC06-PROBE: kept for the test client's clean-up (step f). */
const PROBE_CLEANUP_MS = 10_000;

type Claimed =
  | { ok: true; finish: (code: string) => Promise<MorningTestOutcome>; provider: MorningInvoiceProvider }
  | { ok: false; outcome: MorningTestOutcome };

/** The claim (the person checked again by the database), the key decrypted in memory, and the finish bound to the lease. */
async function claimStoredMorning(orgId: string, userId: string): Promise<Claimed> {
  const keys = secretKeyring();
  if (keys.length === 0) return { ok: false, outcome: { ok: false, code: "no_secret_key" } };
  const supabase = createServiceClient();
  if (!supabase) return { ok: false, outcome: { ok: false, code: "error" } };

  const claimed = await supabase.rpc("invoice_provider_test_claim", { p_org: orgId, p_user: userId });
  if (claimed.error || !claimed.data || typeof claimed.data !== "object" || Array.isArray(claimed.data)) return { ok: false, outcome: { ok: false, code: "error" } };
  const claim = claimed.data as Claim;
  if (typeof claim.refused === "string") {
    if (!REFUSALS.has(claim.refused)) return { ok: false, outcome: { ok: false, code: "error" } };
    return {
      ok: false,
      outcome: { ok: false, code: `refused_${claim.refused}`, retrySeconds: typeof claim.retry_seconds === "number" ? claim.retry_seconds : undefined },
    };
  }
  if (
    typeof claim.lease !== "string" ||
    claim.organization_id !== orgId ||
    typeof claim.envelope !== "string" ||
    typeof claim.account_ref !== "string" ||
    typeof claim.environment !== "string"
  ) {
    return { ok: false, outcome: { ok: false, code: "error" } };
  }
  const lease = claim.lease;
  const finish = async (code: string): Promise<MorningTestOutcome> => {
    const finished = await supabase.rpc("invoice_provider_test_finish", { p_org: orgId, p_lease: lease, p_result: code });
    if (finished.error || typeof finished.data !== "string") return { ok: false, code: "error" };
    return finished.data === "ok" ? { ok: true } : { ok: false, code: finished.data };
  };
  const made = await morningFromCredentials({ organizationId: orgId, envelope: claim.envelope, accountRef: claim.account_ref, environment: claim.environment }, keys);
  if (!made.ok) return { ok: false, outcome: await finish(made.code) };
  return { ok: true, finish, provider: made.provider };
}

/** A fresh token, so the key itself is checked (not a cached token), and the account compared with the stored ref. */
async function checkAccount(provider: MorningInvoiceProvider): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TEST_TIMEOUT_MS);
  try {
    const checked = await provider.account({ signal: controller.signal });
    return checked.ok ? "ok" : checked.code;
  } catch {
    return controller.signal.aborted ? "timeout" : "unreachable";
  } finally {
    clearTimeout(timer);
  }
}

export async function runMorningConnectionTest(orgId: string, userId: string): Promise<MorningTestOutcome> {
  const claimed = await claimStoredMorning(orgId, userId);
  if (!claimed.ok) return claimed.outcome;
  let code: string;
  try {
    code = await checkAccount(claimed.provider);
  } finally {
    forgetMorningToken(claimed.provider.cacheKey);
  }
  return claimed.finish(code);
}

export type MorningProbeOutcome = { ok: true; check: MorningTestOutcome; report: ProbeReport } | { ok: false; code: string; retrySeconds?: number };

/**
 * TEMP-DOC06-PROBE: the stored key checked as "בדיקת חיבור" does, then (only when it passed) the probe's steps against the
 * SANDBOX; the finish records the key check's code only, right after it, within the lease. Remove after DOC-06 sandbox
 * checks are verified.
 */
export async function runMorningSandboxProbe(orgId: string, userId: string): Promise<MorningProbeOutcome> {
  // checked again here, before the claim: never against production, never with MORNING_API_BASE unset
  if (!probeSandboxAllowed()) return { ok: false, code: "not_sandbox" };
  const claimed = await claimStoredMorning(orgId, userId);
  if (!claimed.ok) {
    return claimed.outcome.ok ? { ok: false, code: "error" } : { ok: false, code: claimed.outcome.code, retrySeconds: claimed.outcome.retrySeconds };
  }
  let check: MorningTestOutcome;
  try {
    const code = await checkAccount(claimed.provider);
    // the key check's code is recorded at once, while the claim's lease still holds
    check = await claimed.finish(code);
    if (code !== "ok") return { ok: false, code: check.ok ? code : check.code };
    // review L1: the probe's time starts after the key check. Steps (a) to (e) stop PROBE_CLEANUP_MS before the end, so
    // the test client's clean-up (f) is still tried with the time left
    const steps = new AbortController();
    const cleanup = new AbortController();
    const stepsTimer = setTimeout(() => steps.abort(), PROBE_TIMEOUT_MS - PROBE_CLEANUP_MS);
    const cleanupTimer = setTimeout(() => cleanup.abort(), PROBE_TIMEOUT_MS);
    try {
      const report = await runMorningProbeSteps(claimed.provider, {
        today: zoneDate(new Date()),
        signal: steps.signal,
        cleanupSignal: cleanup.signal,
        invoiceRef: randomUUID(),
        receiptRef: randomUUID(),
        receiptNameRef: randomUUID(),
        fieldsRef: randomUUID(),
      });
      return { ok: true, check, report };
    } finally {
      clearTimeout(stepsTimer);
      clearTimeout(cleanupTimer);
    }
  } finally {
    forgetMorningToken(claimed.provider.cacheKey);
  }
}

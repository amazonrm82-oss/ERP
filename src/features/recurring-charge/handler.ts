// SUB-06..08 (owner (780) א): the OPS-04 handler of recurring.charge. Pure of the database: it gets the two worker calls
// (public.recurring_charge_claim and public.recurring_charge_record, service_role, on the job's live lease), the business's
// clearing provider (the payment-links provider layer) and the token's decryption (INT-02). The CHARGE ROW'S ID is the
// provider's idempotency key, so a retried job never charges twice. Every check lives in the claim. Nothing here carries card
// details: the token is a provider id, opened in memory for one call and never logged.
//
// Two modes: charge (the cycle's charge; after a decline the record answers the customer's page as the next step) and page
// (the provider's hosted page where the customer saves or updates a card: a person's request, or after a decline).

import { z } from "zod";

import type { ClaimedJob, JobHandler, JobOutcome } from "@/features/jobs/registry";
import { PAYMENT_PROVIDER_TIMEOUT_MS, providerFailure, withTimeout } from "@/features/payment-links/page-handler";
import type { PaymentProvider } from "@/features/payment-links/providers/types";

const refusedSchema = z.object({ refused: z.string().regex(/^[a-z_:]{1,40}$/) }).passthrough();
const chargeSchema = z.object({
  mode: z.literal("charge"),
  charge_id: z.string(),
  provider: z.string(),
  token_ciphertext: z.string(),
  token_ref: z.string(),
  amount_agorot: z.number().int().positive(),
  currency: z.literal("ILS"),
  reference: z.string(),
});
const pageSchema = z.object({
  mode: z.literal("page"),
  charge_id: z.string().nullable(),
  setup_id: z.string(),
  provider: z.string(),
  organization_id: z.string(),
  title: z.string(),
});
const claimSchema = z.union([refusedSchema, chargeSchema, pageSchema]);
const recordSchema = z.object({ status: z.string(), page: z.unknown().optional() }).passthrough();

export type RecurringChargeCalls = {
  claim: (job: ClaimedJob) => Promise<unknown>;
  record: (job: ClaimedJob, result: Record<string, unknown>) => Promise<unknown>;
};

export type RecurringChargeDeps = {
  calls: RecurringChargeCalls;
  provider: PaymentProvider;
  decrypt: (envelope: string, organizationId: string, tokenRef: string) => string;
  timeoutMs?: number;
};

/** The job's outcome from a record's answer: stale and pending go back to the queue; anything else is done. */
function finishFrom(answer: unknown): JobOutcome {
  const recorded = recordSchema.safeParse(answer);
  if (!recorded.success) return { status: "failed", error: "record answered an unexpected shape" };
  if (recorded.data.status === "stale") return { status: "failed", error: "stale lease" };
  if (recorded.data.status === "pending") return { status: "failed", error: "provider retry" };
  return { status: "done" };
}

async function makePage(job: ClaimedJob, page: z.infer<typeof pageSchema>, deps: RecurringChargeDeps): Promise<JobOutcome> {
  let result: Record<string, unknown>;
  try {
    const made = await withTimeout(
      deps.provider.createTokenPage({ setupId: page.setup_id, organizationId: page.organization_id, title: page.title }),
      deps.timeoutMs ?? PAYMENT_PROVIDER_TIMEOUT_MS,
    );
    result =
      made === "timeout"
        ? { mode: "page", setup_id: page.setup_id, ok: false, code: "timeout", final: false }
        : { mode: "page", setup_id: page.setup_id, ok: true, provider_page_id: made.providerLinkId, hosted_url: made.hostedUrl };
  } catch (error) {
    result = { mode: "page", setup_id: page.setup_id, ...providerFailure(error) };
  }
  return finishFrom(await deps.calls.record(job, result));
}

/** Why a token cannot be decrypted: both codes are ours, never the customer's card (INT-02's SecretError codes). */
export function tokenFailureCode(error: unknown): "secret_key_missing" | "token_unreadable" {
  const code = error && typeof error === "object" && "code" in error ? (error as { code: unknown }).code : null;
  return code === "no_key" || code === "bad_key" || code === "unknown_version" ? "secret_key_missing" : "token_unreadable";
}

export function createRecurringChargeHandler(deps: RecurringChargeDeps): JobHandler {
  return async (job) => {
    const claimed = claimSchema.safeParse(await deps.calls.claim(job));
    if (!claimed.success) return { status: "failed", error: "claim answered an unexpected shape" };
    const answer = claimed.data;
    if ("refused" in answer) {
      if (answer.refused === "stale") return { status: "failed", error: "stale lease" };
      if (answer.refused === "finished") return { status: "done" };
      return { status: "failed", error: `refused ${answer.refused}`, final: true, receipt: { provider: null, errorCode: answer.refused } };
    }
    if (answer.mode === "page") {
      if (answer.provider !== deps.provider.code) {
        return finishFrom(await deps.calls.record(job, { mode: "page", setup_id: answer.setup_id, ok: false, code: "provider_changed", final: true }));
      }
      return makePage(job, answer, deps);
    }
    if (answer.provider !== deps.provider.code) {
      return finishFrom(await deps.calls.record(job, { mode: "charge", ok: false, code: "provider_changed", final: true }));
    }
    let token: string;
    try {
      token = deps.decrypt(answer.token_ciphertext, job.organization_id, answer.token_ref);
    } catch (error) {
      // nothing reached the provider on this try; the code is ours (the database never counts it as a decline)
      return finishFrom(await deps.calls.record(job, { mode: "charge", ok: false, code: tokenFailureCode(error), final: true }));
    }
    let result: Record<string, unknown>;
    try {
      const charge = await withTimeout(
        deps.provider.chargeToken({
          idempotencyKey: answer.charge_id,
          token,
          amountAgorot: answer.amount_agorot,
          currency: answer.currency,
          reference: answer.reference,
        }),
        deps.timeoutMs ?? PAYMENT_PROVIDER_TIMEOUT_MS,
      );
      result =
        charge === "timeout"
          ? { mode: "charge", ok: false, code: "timeout", final: false }
          : charge.ok
            ? { mode: "charge", ok: true, provider_payment_id: charge.providerPaymentId }
            : { mode: "charge", ok: false, code: charge.code, final: charge.final };
    } catch (error) {
      result = { mode: "charge", ...providerFailure(error) };
    }
    const recorded = await deps.calls.record(job, result);
    const parsed = recordSchema.safeParse(recorded);
    if (parsed.success && parsed.data.status === "page") {
      const page = pageSchema.safeParse(parsed.data.page);
      // the decline stands; a page that cannot be read now is made on the next try (the claim answers it again)
      if (!page.success) return { status: "failed", error: "page answered an unexpected shape" };
      return makePage(job, page.data, deps);
    }
    return finishFrom(recorded);
  };
}

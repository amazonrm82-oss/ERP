// BIL-04/07 (owner (419) א, (461) ב): the OPS-04 handler of billing.charge (a charge, then its invoice; the payment-method
// page is made by a direct server call, method-server.ts, never through the queue). Pure of the database: it gets the two worker calls
// (public.billing_claim and public.billing_record, service_role, on the job's live lease), the clearing provider, the platform
// invoice provider and the token's encryption (INT-02). The billing REQUEST'S ID is the provider's idempotency key, so a
// retry never charges twice; the invoice's id is the invoice provider's. Every check lives in the claim.

import { z } from "zod";

import type { ClaimedJob, JobHandler, JobOutcome } from "@/features/jobs/registry";

import type { BillingProvider, PlatformInvoiceProvider } from "./providers/types";

export const BILLING_CALL_TIMEOUT_MS = 10_000;

const refusedSchema = z.object({ refused: z.string().regex(/^[a-z_:]{1,40}$/) }).passthrough();
const chargeSchema = z.object({
  mode: z.literal("charge"),
  request_id: z.string(),
  provider: z.string(),
  token_ciphertext: z.string(),
  token_ref: z.string(),
  amount_agorot: z.number().int().positive(),
  currency: z.literal("ILS"),
  description: z.string(),
});
const invoiceSchema = z.object({
  mode: z.literal("invoice"),
  request_id: z.string(),
  invoice_id: z.string(),
  number: z.number().int().positive(),
  issued_on: z.string(),
  business_name: z.string(),
  business_tax_id: z.string().nullable(),
  description: z.string(),
  net_agorot: z.number().int().nonnegative(),
  vat_rate_bp: z.number().int().nonnegative(),
  vat_agorot: z.number().int().nonnegative(),
  total_agorot: z.number().int().nonnegative(),
  currency: z.literal("ILS"),
  to: z.string().nullable(),
});
const claimSchema = z.union([refusedSchema, chargeSchema, invoiceSchema]);
const recordSchema = z.object({ status: z.string(), invoice: z.unknown().optional() }).passthrough();

export type BillingCalls = {
  claim: (job: ClaimedJob) => Promise<unknown>;
  record: (job: ClaimedJob, result: Record<string, unknown>) => Promise<unknown>;
};

export type BillingTokenCrypto = {
  encrypt: (plain: string, tokenRef: string) => string;
  decrypt: (envelope: string, tokenRef: string) => string;
};

export type BillingHandlerDeps = {
  calls: BillingCalls;
  provider: BillingProvider;
  invoices: PlatformInvoiceProvider;
  crypto: BillingTokenCrypto;
  timeoutMs?: number;
};

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T | "timeout"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/** The job's outcome from a record's answer: stale and pending go back to the queue; anything else is done. */
function finishFrom(answer: unknown): JobOutcome {
  const recorded = recordSchema.safeParse(answer);
  if (!recorded.success) return { status: "failed", error: "record answered an unexpected shape" };
  if (recorded.data.status === "stale") return { status: "failed", error: "stale lease" };
  if (recorded.data.status === "pending") return { status: "failed", error: "provider retry" };
  return { status: "done" };
}

async function issueInvoice(job: ClaimedJob, invoice: z.infer<typeof invoiceSchema>, deps: BillingHandlerDeps): Promise<JobOutcome> {
  const ms = deps.timeoutMs ?? BILLING_CALL_TIMEOUT_MS;
  let result: Record<string, unknown>;
  try {
    const issued = await withTimeout(
      deps.invoices.issue({
        invoiceId: invoice.invoice_id,
        number: invoice.number,
        issuedOn: invoice.issued_on,
        businessName: invoice.business_name,
        businessTaxId: invoice.business_tax_id,
        description: invoice.description,
        netAgorot: invoice.net_agorot,
        vatRateBp: invoice.vat_rate_bp,
        vatAgorot: invoice.vat_agorot,
        totalAgorot: invoice.total_agorot,
        currency: invoice.currency,
      }),
      ms,
    );
    if (issued === "timeout") {
      result = { mode: "invoice", ok: false, code: "timeout", final: false };
    } else if (!issued.ok) {
      result = { mode: "invoice", ok: false, code: issued.code, final: issued.final };
    } else {
      let emailed = false;
      if (invoice.to) {
        try {
          emailed = (await withTimeout(deps.invoices.email(issued.documentId, invoice.to), ms)) === true;
        } catch {
          emailed = false;
        }
      }
      result = { mode: "invoice", ok: true, provider_document_id: issued.documentId, emailed };
    }
  } catch {
    result = { mode: "invoice", ok: false, code: "unreachable", final: false };
  }
  return finishFrom(await deps.calls.record(job, result));
}

/** Delta review NEW-1 / M2: why a token cannot be decrypted (the codes of INT-02's SecretError); both codes are ours. */
export function decryptFailureCode(error: unknown): "secret_key_missing" | "token_unreadable" {
  const code = error && typeof error === "object" && "code" in error ? (error as { code: unknown }).code : null;
  return code === "no_key" || code === "bad_key" || code === "unknown_version" ? "secret_key_missing" : "token_unreadable";
}

export function createBillingHandler(deps: BillingHandlerDeps): JobHandler {
  return async (job) => {
    const claimed = claimSchema.safeParse(await deps.calls.claim(job));
    if (!claimed.success) return { status: "failed", error: "claim answered an unexpected shape" };
    const answer = claimed.data;
    if ("refused" in answer) {
      if (answer.refused === "stale") return { status: "failed", error: "stale lease" };
      if (answer.refused === "finished") return { status: "done" };
      return { status: "failed", error: `refused ${answer.refused}`, final: true, receipt: { provider: null, errorCode: answer.refused } };
    }
    if (answer.mode === "invoice") return issueInvoice(job, answer, deps);
    const ms = deps.timeoutMs ?? BILLING_CALL_TIMEOUT_MS;

    if (answer.provider !== deps.provider.code) {
      await deps.calls.record(job, { mode: "charge", ok: false, code: "provider_changed", final: true });
      return { status: "failed", error: "provider changed", final: true, receipt: { provider: null, errorCode: "provider_changed" } };
    }

    // charge
    let token: string;
    try {
      token = deps.crypto.decrypt(answer.token_ciphertext, answer.token_ref);
    } catch (error) {
      // nothing reached the provider on this try. Delta review NEW-1 / M2: both are ours (app.billing_our_code), never the
      // customer's failure: a key version we do not hold (secret_key_missing) and an envelope our server made that does not
      // open with a key we hold (token_unreadable: key material changed, or tampering)
      return finishFrom(await deps.calls.record(job, { mode: "charge", ok: false, code: decryptFailureCode(error), final: true }));
    }
    let result: Record<string, unknown>;
    try {
      const charge = await withTimeout(
        deps.provider.chargeToken({
          idempotencyKey: answer.request_id,
          token,
          amountAgorot: answer.amount_agorot,
          currency: answer.currency,
          description: answer.description,
        }),
        ms,
      );
      result =
        charge === "timeout"
          ? { mode: "charge", ok: false, code: "timeout", final: false }
          : charge.ok
            ? { mode: "charge", ok: true, provider_payment_id: charge.providerPaymentId }
            : { mode: "charge", ok: false, code: charge.code, final: charge.final };
    } catch {
      result = { mode: "charge", ok: false, code: "unreachable", final: false };
    }
    const recorded = await deps.calls.record(job, result);
    const parsed = recordSchema.safeParse(recorded);
    if (parsed.success && parsed.data.status === "invoice") {
      const invoice = invoiceSchema.safeParse(parsed.data.invoice);
      // the charge stands; an invoice that cannot be read now is issued on the next try (the claim answers it again)
      if (!invoice.success) return { status: "failed", error: "invoice answered an unexpected shape" };
      return issueInvoice(job, invoice.data, deps);
    }
    return finishFrom(recorded);
  };
}

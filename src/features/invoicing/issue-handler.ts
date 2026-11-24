// DOC-07 / DOC-09 (owner (398) א): the OPS-04 handler of invoice.issue. Pure of the database: it gets the two worker calls
// (public.invoice_issue_claim and public.invoice_issue_record, service_role, on the job's live lease) and the invoice
// provider, and asks the provider for the stored request with the request's id as the provider's idempotency key, so a
// retry never issues twice. Every check lives in the claim; the queue holds the request's id only.

import { z } from "zod";

import type { ClaimedJob, JobHandler } from "@/features/jobs/registry";

import { providerFailureCode } from "./provider-events";
import {
  ISSUABLE_DOCUMENT_TYPES,
  providerSource,
  type CreditRequest,
  type DocumentMatch,
  type InvoicePayment,
  type InvoiceProvider,
  type InvoiceProviderSource,
  type IssueRequest,
  type ProviderCredentials,
  type ProviderDocument,
} from "./providers/types";

export const PROVIDER_TIMEOUT_MS = 10_000;

const linesSchema = z.array(
  z.object({
    description: z.string(),
    quantity: z.number(),
    unit_price_agorot: z.number(),
    discount_agorot: z.number(),
    vat_exempt: z.boolean(),
    // owner (410) ב: the product the line came from (a product of this business)
    product_id: z.string().nullable().optional(),
  }),
);

const productSchema = z.object({
  external_ref: z.string(),
  name: z.string(),
  sku: z.string().nullable(),
  unit: z.string().nullable(),
  price_agorot: z.number(),
  price_includes_vat: z.boolean(),
  vat_exempt: z.boolean(),
});
const totalsSchema = z.object({
  net_agorot: z.number(),
  vat_agorot: z.number(),
  total_agorot: z.number(),
  rate_bp: z.number(),
  prices_include_vat: z.boolean(),
});

/** DOC-07: a document to issue, as the database stored it. */
export const issueRequestSchema = z.object({
  doc_type: z.enum(ISSUABLE_DOCUMENT_TYPES),
  doc_date: z.string(),
  due_date: z.string().nullable(),
  locale: z.enum(["he", "en"]),
  send_email: z.boolean(),
  customer: z.object({
    external_ref: z.string(),
    name: z.string(),
    tax_id: z.string().nullable(),
    address: z.string().nullable(),
    email: z.string().nullable(),
    is_business: z.boolean(),
  }),
  lines: linesSchema,
  totals: totalsSchema,
});

/** DOC-14: a credit invoice against one of our provider's documents, as the database stored it (migration invoice_credit). */
export const creditRequestSchema = z.object({
  doc_type: z.literal("credit_invoice"),
  doc_date: z.string(),
  original_provider_document_id: z.string(),
  reason: z.string(),
  lines: linesSchema,
  totals: totalsSchema,
});

export const requestSchema = z.union([issueRequestSchema, creditRequestSchema]);

/** DOC-06: the business's key for a provider that needs one, as the claim answers it (INT-02 envelope only). */
export const credentialsSchema = z
  .object({ organization_id: z.string(), envelope: z.string(), account_ref: z.string().regex(/^[0-9a-f]{64}$/), environment: z.string() })
  .nullable()
  .optional();

export function claimedCredentials(value: z.infer<typeof credentialsSchema>): ProviderCredentials | null {
  return value ? { organizationId: value.organization_id, envelope: value.envelope, accountRef: value.account_ref, environment: value.environment } : null;
}

/** Owner (478) ב: the payments a receipt names, as the claim read them again (app.invoice_issue_payments_of). */
const paymentsSchema = z
  .array(
    z.object({
      payment_id: z.string(),
      method: z.enum(["credit", "transfer", "cash", "cheque", "bit_paybox", "standing_order", "other"]),
      amount_agorot: z.number(),
      paid_on: z.string(),
      installments: z.number().nullable(),
      cheque_number: z.string().nullable(),
      cheque_bank: z.string().nullable(),
      cheque_bank_name: z.string().nullable().optional(),
      cheque_branch: z.string().nullable(),
      // owner (502): the cheque's account number (claims queued before 021374 do not carry it)
      cheque_account: z.string().nullable().optional(),
      cheque_due_date: z.string().nullable(),
    }),
  )
  .optional();

export function claimedPayments(value: z.infer<typeof paymentsSchema>): InvoicePayment[] {
  return (value ?? []).map((p) => ({
    method: p.method,
    amountAgorot: p.amount_agorot,
    date: p.paid_on,
    installments: p.installments,
    cheque:
      p.method === "cheque"
        ? { number: p.cheque_number, bank: p.cheque_bank, bankName: p.cheque_bank_name ?? null, branch: p.cheque_branch, account: p.cheque_account ?? null, dueDate: p.cheque_due_date }
        : null,
  }));
}

/**
 * Owner (477) ג (021377, app.invoice_issue_match_of): what the request's document would be at the provider, and the provider
 * document ids already recorded here for that customer, date and type. Ids, codes and amounts only.
 */
const matchSchema = z
  .object({
    type: z.enum([...ISSUABLE_DOCUMENT_TYPES, "credit_invoice"]),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    total_agorot: z.number().int(),
    customer_ref: z.string().nullable(),
    kept_client_id: z.string().nullable(),
    original_provider_document_id: z.string().nullable(),
    recorded_ids: z.array(z.string()),
  })
  .nullable()
  .optional();

export function claimedMatch(value: z.infer<typeof matchSchema>): DocumentMatch | null {
  return value
    ? {
        type: value.type,
        date: value.date,
        totalAgorot: value.total_agorot,
        customerRef: value.customer_ref,
        keptClientId: value.kept_client_id,
        originalProviderDocumentId: value.original_provider_document_id,
        recordedIds: value.recorded_ids,
      }
    : null;
}

const claimSchema = z.union([
  z.object({ refused: z.string().regex(/^[a-z_:]{1,40}$/) }).passthrough(),
  z.object({
    request_id: z.string(),
    provider: z.string(),
    request: requestSchema,
    late: z.boolean().optional(),
    credentials: credentialsSchema,
    payments: paymentsSchema,
    // DOC-13: the provider's customer id kept for this customer, and whether it was made with the details sent now
    provider_customer: z.object({ id: z.string(), current: z.boolean() }).nullable().optional(),
    // owner (410) ב: the products the lines name, our details, and the provider's kept id with whether it is current
    provider_products: z
      .array(z.object({ product_id: z.string(), product: productSchema, kept: z.object({ id: z.string(), current: z.boolean() }).nullable() }))
      .optional(),
    match: matchSchema,
  }),
  // RVW-123: a late claim (a request closed or marked stale after an earlier try) answers the request's id and provider only,
  // for a lookup by the request's id; never the stored request with the customer
  z.object({
    request_id: z.string(),
    provider: z.string(),
    late: z.literal(true),
    credentials: credentialsSchema,
    // review H1: the document's date, so the lookup searches that day only
    doc_date: z.string().nullable().optional(),
    match: matchSchema,
  }),
]);

const recordSchema = z.object({ status: z.enum(["issued", "unrecorded", "failed", "pending", "stale"]) }).passthrough();

/** The provider's request, from the database's stored request (never from the browser). */
export function providerRequest(requestId: string, stored: z.infer<typeof issueRequestSchema>, productIds?: ReadonlyMap<string, string>): IssueRequest {
  return {
    idempotencyKey: requestId,
    type: stored.doc_type,
    date: stored.doc_date,
    dueDate: stored.due_date,
    locale: stored.locale,
    sendEmail: stored.send_email,
    customer: {
      externalRef: stored.customer.external_ref,
      name: stored.customer.name,
      taxId: stored.customer.tax_id,
      address: stored.customer.address,
      email: stored.customer.email,
      isBusiness: stored.customer.is_business,
    },
    lines: stored.lines.map((line) => ({
      ...(line.product_id && productIds?.has(line.product_id) ? { providerProductId: productIds.get(line.product_id) } : {}),
      description: line.description,
      quantity: line.quantity,
      unitPriceAgorot: line.unit_price_agorot,
      discountAgorot: line.discount_agorot,
      vatExempt: line.vat_exempt,
    })),
    totals: {
      netAgorot: stored.totals.net_agorot,
      vatAgorot: stored.totals.vat_agorot,
      totalAgorot: stored.totals.total_agorot,
      rateBp: stored.totals.rate_bp,
      pricesIncludeVat: stored.totals.prices_include_vat,
    },
  };
}

/** DOC-14: the provider's credit request, from the stored credit request (never from the browser). */
export function providerCreditRequest(requestId: string, stored: z.infer<typeof creditRequestSchema>): CreditRequest {
  return {
    idempotencyKey: requestId,
    originalProviderDocumentId: stored.original_provider_document_id,
    date: stored.doc_date,
    reason: stored.reason,
    lines: stored.lines.map((line) => ({
      description: line.description,
      quantity: line.quantity,
      unitPriceAgorot: line.unit_price_agorot,
      discountAgorot: line.discount_agorot,
      vatExempt: line.vat_exempt,
    })),
    totals: {
      netAgorot: stored.totals.net_agorot,
      vatAgorot: stored.totals.vat_agorot,
      totalAgorot: stored.totals.total_agorot,
      rateBp: stored.totals.rate_bp,
      pricesIncludeVat: stored.totals.prices_include_vat,
    },
  };
}

/**
 * Review M1: a provider call within its time. When the time runs out the call's signal fires, so the adapter sends nothing
 * more (never a document after the handler gave up and the next try may begin), and the handler answers "timeout".
 */
export function withDeadline<T>(work: (signal: AbortSignal) => Promise<T>, ms: number, overall?: AbortSignal): Promise<T | "timeout"> {
  // delta review: the handler's overall deadline (its lease less a margin) is composed with the call's own
  if (overall?.aborted) return Promise.resolve("timeout");
  const controller = new AbortController();
  const signal = overall ? AbortSignal.any([controller.signal, overall]) : controller.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onOverall: (() => void) | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve("timeout");
    }, ms);
    if (overall) {
      onOverall = () => resolve("timeout");
      overall.addEventListener("abort", onOverall, { once: true });
    }
  });
  return Promise.race([work(signal), timeout]).finally(() => {
    clearTimeout(timer);
    if (overall && onOverall) overall.removeEventListener("abort", onOverall);
  });
}

/** The margin kept before the job's lease ends: nothing is sent to the provider after it. */
export const LEASE_MARGIN_MS = 15_000;
/** Without a lease reading, the whole handler's budget. */
export const HANDLER_BUDGET_MS = 90_000;

/** One deadline for a whole handler run; `done` clears its timer. */
export function overallDeadline(ms: number): { signal: AbortSignal; done: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(0, ms));
  return { signal: controller.signal, done: () => clearTimeout(timer) };
}

/** Owner (480) ג: the provider's own totals, sent with the answer (the record keeps the provider's when they differ). */
function providerTotals(document: ProviderDocument): Record<string, unknown> {
  const pair = typeof document.netAgorot === "number" && typeof document.vatAgorot === "number";
  return {
    provider_totals: {
      total_agorot: document.totalAgorot,
      ...(pair ? { net_agorot: document.netAgorot, vat_agorot: document.vatAgorot } : {}),
    },
  };
}

export type InvoiceIssueCalls = {
  claim: (job: ClaimedJob) => Promise<unknown>;
  record: (job: ClaimedJob, result: Record<string, unknown>) => Promise<unknown>;
};

export function createInvoiceIssueHandler(deps: {
  calls: InvoiceIssueCalls;
  provider: InvoiceProvider | InvoiceProviderSource;
  timeoutMs?: number;
  /** delta review: what is left of the job's lease (the overall deadline is that less LEASE_MARGIN_MS) */
  timeLeftMs?: (job: ClaimedJob) => number;
}): JobHandler {
  const source = providerSource(deps.provider);
  return async (job) => {
    const budget = deps.timeLeftMs ? deps.timeLeftMs(job) - LEASE_MARGIN_MS : HANDLER_BUDGET_MS;
    // delta review: no time left before the claim = handed back uncounted, never claimed
    if (budget <= 0) return { status: "yield" };
    const deadline = overallDeadline(budget);
    try {
      return await runIssue(job, deadline.signal);
    } finally {
      deadline.done();
    }
  };

  async function runIssue(job: ClaimedJob, overall: AbortSignal): ReturnType<JobHandler> {
    const claimed = claimSchema.safeParse(await deps.calls.claim(job));
    if (!claimed.success) return { status: "failed", error: "claim answered an unexpected shape" };
    const answer = claimed.data;
    if ("refused" in answer) {
      if (answer.refused === "stale") return { status: "failed", error: "stale lease" };
      // the request already ended, or the claim ended it: nothing is asked of the provider
      if (answer.refused === "finished") return { status: "done" };
      return { status: "failed", error: `refused ${answer.refused}`, final: true, receipt: { provider: null, errorCode: answer.refused } };
    }
    // the request was made for this provider; another one offered now never issues it: the request ends failed at once
    if (answer.provider !== source.name) {
      await deps.calls.record(job, { ok: false, code: "provider_changed", final: true });
      return { status: "failed", error: "provider changed", final: true, receipt: { provider: null, errorCode: "provider_changed" } };
    }

    // a request closed or marked stale after an earlier try: LOOKUP ONLY, never a new issue (the same key finds what an
    // earlier try may have made; not found = nothing reached the provider, the closed request stays final)
    const timeoutMs = deps.timeoutMs ?? PROVIDER_TIMEOUT_MS;
    // DOC-06: the provider for this business (a per-business provider from the claim's credentials, decrypted in memory);
    // a missing or unreadable key ends the request at once with an auth code (DOC-16 tells the owners the connection fell)
    let connected: Awaited<ReturnType<InvoiceProviderSource["connect"]>>;
    try {
      connected = await source.connect(claimedCredentials(answer.credentials));
    } catch {
      connected = { ok: false, kind: "auth", code: "secret_unreadable" };
    }
    if (!connected.ok) {
      return finish(await deps.calls.record(job, { ok: false, code: providerFailureCode(connected), final: connected.kind !== "retry" }));
    }
    const provider = connected.provider;
    if (!("request" in answer)) {
      return finish(await deps.calls.record(job, await lookUp(provider, answer.request_id, answer.doc_date ?? null, timeoutMs, overall, claimedMatch(answer.match))));
    }
    // an answer of the shape before RVW-123 may still carry late with the request: a lookup all the same
    if (answer.late === true) {
      return finish(await deps.calls.record(job, await lookUp(provider, answer.request_id, answer.request.doc_date, timeoutMs, overall, claimedMatch(answer.match))));
    }

    // DOC-13: the customer at the provider, made or updated with OUR details whenever nothing is kept for them or the kept id
    // was made with other details (Mexuz is the source); the id it answers is kept by the record, also when the document
    // then fails. A lookup (late, above) asks nothing about the customer.
    const stored = answer.request;
    let providerCustomerId: string | null = null;
    let customerKept: string | null = null;
    // owner (477) ג: the pre-check matches by customer, day, type and total (the kept provider customer id proves a customer;
    // the search is never narrowed, review H2), never taking a document already recorded here
    const match = claimedMatch(answer.match);
    // lead, 24 November 2026: only a request this job already tried (its second claim on) may be at the provider, so only then
    // does the pre-check look; a late lookup (above) always looks. Delta review L-1: anything but a plain first claim (a missing
    // or odd attempt number included) counts as an earlier try, so the lookup runs
    const earlierTry = job.attempt !== 1;
    const hints = { keptClientId: match?.keptClientId ?? answer.provider_customer?.id ?? null, recordedIds: match?.recordedIds ?? [], earlierTry };
    // a credit names the provider's original, which holds its customer: nothing is asked about the customer
    if (stored.doc_type !== "credit_invoice") {
      const kept = answer.provider_customer ?? null;
      if (kept && kept.current) {
        providerCustomerId = kept.id;
      } else {
        const request = providerRequest(answer.request_id, stored);
        let upserted: Awaited<ReturnType<InvoiceProvider["upsertCustomer"]>> | "timeout" | "unreachable";
        try {
          upserted = await withDeadline((signal) => provider.upsertCustomer(request.customer, kept?.id ?? null, { signal }), timeoutMs, overall);
        } catch {
          upserted = "unreachable";
        }
        if (upserted === "timeout" || upserted === "unreachable" || !upserted.ok) {
          // nothing was issued in this try; the record's rules decide as for any provider failure (the queue tries again on
          // a retryable one, with the same key)
          return finish(await deps.calls.record(job, upsertFailure("customer", upserted)));
        }
        providerCustomerId = upserted.providerCustomerId;
        customerKept = upserted.providerCustomerId;
      }
    }

    // owner (410) ב: each product a line names, made or updated with OUR details when nothing is kept or the kept id is
    // stale; a failure is a failed try like the customer's (an id already got in this try is still kept)
    const productIds = new Map<string, string>();
    const productsKept: Record<string, string> = {};
    if (stored.doc_type !== "credit_invoice") {
      for (const item of answer.provider_products ?? []) {
        if (item.kept && item.kept.current) {
          productIds.set(item.product_id, item.kept.id);
          continue;
        }
        let upserted: Awaited<ReturnType<InvoiceProvider["upsertProduct"]>> | "timeout" | "unreachable";
        try {
          upserted = await withDeadline(
            (signal) => provider.upsertProduct({
              externalRef: item.product.external_ref,
              name: item.product.name,
              sku: item.product.sku,
              unit: item.product.unit,
              priceAgorot: item.product.price_agorot,
              priceIncludesVat: item.product.price_includes_vat,
              vatExempt: item.product.vat_exempt,
            }, item.kept?.id ?? null, { signal }),
            timeoutMs,
            overall,
          );
        } catch {
          upserted = "unreachable";
        }
        if (upserted === "timeout" || upserted === "unreachable" || !upserted.ok) {
          return finish(await deps.calls.record(job, withKept(upsertFailure("product", upserted), customerKept, productsKept)));
        }
        productIds.set(item.product_id, upserted.providerProductId);
        productsKept[item.product_id] = upserted.providerProductId;
      }
    }

    const payments = claimedPayments(answer.payments);
    const call = (signal: AbortSignal) =>
      stored.doc_type === "credit_invoice"
        ? provider.creditDocument(providerCreditRequest(answer.request_id, stored), { signal, recordedIds: hints.recordedIds, earlierTry })
        : provider.issueDocument({ ...providerRequest(answer.request_id, stored, productIds), providerCustomerId, payments }, { signal, ...hints });
    let issued: Awaited<ReturnType<InvoiceProvider["issueDocument"]>> | "timeout" | "unreachable";
    try {
      issued = await withDeadline(call, timeoutMs, overall);
    } catch {
      // the adapter threw (no connection): nothing is known to have happened, as after a timeout; told apart in the code only
      issued = "unreachable";
    }
    const answered: Record<string, unknown> =
      issued === "timeout" || issued === "unreachable"
        ? { ok: false, code: issued, final: false }
        : issued.ok
          ? {
              ok: true,
              provider_document_id: issued.document.providerDocumentId,
              number: issued.document.number,
              // DOC-10: the provider's allocation outcome as it answered it (the database keeps the closed list's codes only)
              allocation: issued.document.allocation,
              ...providerTotals(issued.document),
            }
          : { ok: false, code: providerFailureCode(issued), final: issued.kind !== "retry" };
    const result = withKept(answered, customerKept, productsKept);
    return finish(await deps.calls.record(job, result));
  }
}

/**
 * A late request: LOOKUP ONLY (by the request's id, the provider's idempotency key, and owner (477) ג's match), never a new
 * issue.
 */
async function lookUp(
  provider: InvoiceProvider,
  requestId: string,
  date: string | null,
  timeoutMs: number,
  overall?: AbortSignal,
  match: DocumentMatch | null = null,
): Promise<Record<string, unknown>> {
  let found: Awaited<ReturnType<InvoiceProvider["findDocument"]>> | "timeout" | "unreachable";
  try {
    found = await withDeadline((signal) => provider.findDocument(requestId, { signal, date, match }), timeoutMs, overall);
  } catch {
    found = "unreachable";
  }
  if (found === "timeout" || found === "unreachable") return { ok: false, code: found, final: false };
  if (found.ok) {
    return {
      ok: true,
      provider_document_id: found.document.providerDocumentId,
      number: found.document.number,
      allocation: found.document.allocation,
      ...providerTotals(found.document),
    };
  }
  return found.code === "not_found"
    ? { ok: false, code: "not_at_provider", final: true }
    : { ok: false, code: providerFailureCode(found), final: found.kind !== "retry" };
}

/** A failed customer or product upsert, as the record takes a provider failure (nothing was issued in this try). */
function upsertFailure(what: "customer" | "product", upserted: "timeout" | "unreachable" | { ok: false; kind: "retry" | "refused" | "auth"; code: string }): Record<string, unknown> {
  return typeof upserted === "string"
    ? { ok: false, code: `${what}_${upserted}`, final: false }
    : { ok: false, code: `${what}_${providerFailureCode(upserted)}`.slice(0, 64), final: upserted.kind !== "retry" };
}

/** The answer with the provider ids this try got (the record keeps them whatever the document's outcome). */
function withKept(answer: Record<string, unknown>, customer: string | null, products: Record<string, string>): Record<string, unknown> {
  return {
    ...answer,
    ...(customer === null ? {} : { provider_customer_id: customer }),
    ...(Object.keys(products).length === 0 ? {} : { provider_product_ids: products }),
  };
}

/** The job's outcome from the record's answer. */
function finish(answer: unknown): Awaited<ReturnType<JobHandler>> {
  const recorded = recordSchema.safeParse(answer);
  if (!recorded.success) return { status: "failed", error: "record answered an unexpected shape" };
  const status = recorded.data.status;
  if (status === "stale") return { status: "failed", error: "stale lease" };
  // nothing is known to have happened at the provider: the queue tries again with the same key
  if (status === "pending") return { status: "failed", error: "provider retry" };
  return { status: "done" };
}

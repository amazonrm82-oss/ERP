// DOC-11 / DOC-12 (owner (270) (2) א): the OPS-04 handler of documents.pull and documents.import. Pure of the database: it
// gets the two worker calls (public.invoice_documents_claim and public.invoice_documents_record, service_role, on the job's
// live lease) and the invoice provider, asks the provider for ONE page of the range the claim answered and hands the page on
// as the contract's fields only. Matching, the "to assign" list and every rule live in the record; the queue holds the
// pull's id only.

import { z } from "zod";

import type { ClaimedJob, JobHandler } from "@/features/jobs/registry";

import { claimedCredentials, credentialsSchema, HANDLER_BUDGET_MS, LEASE_MARGIN_MS, overallDeadline, PROVIDER_TIMEOUT_MS, withDeadline } from "./issue-handler";
import { providerFailureCode } from "./provider-events";
import { providerSource, type InvoiceProvider, type InvoiceProviderSource, type ProviderDocument } from "./providers/types";

const claimSchema = z.union([
  z.object({ refused: z.string().regex(/^[a-z_:]{1,40}$/) }).passthrough(),
  z.object({
    pull_id: z.string(),
    kind: z.enum(["pull", "import"]),
    provider: z.string(),
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    cursor: z.string().max(500).nullable(),
    page_size: z.number().int().min(1).max(100),
    // DOC-06: the business's key for a provider that needs one (INT-02 envelope only)
    credentials: credentialsSchema,
  }),
]);

const recordSchema = z.object({ status: z.enum(["more", "waiting", "paused", "done", "failed", "pending", "stale"]) }).passthrough();

/** The page size the record takes at most (public.invoice_documents_record refuses a longer page). */
export const PULL_PAGE_MAX = 100;

/** One provider document as the record takes it (app.invoice_document_shape): the contract's fields, nothing more. */
export function providerDocumentJson(document: ProviderDocument): Record<string, unknown> {
  const client = document.client ?? null;
  return {
    provider_document_id: document.providerDocumentId,
    type: document.type,
    number: document.number,
    date: document.date,
    due_date: document.dueDate ?? null,
    total_agorot: document.totalAgorot,
    net_agorot: document.netAgorot ?? null,
    vat_agorot: document.vatAgorot ?? null,
    rate_bp: document.rateBp ?? null,
    allocation_number: document.allocation.status === "allocated" ? document.allocation.number : null,
    request_ref: document.requestRef ?? null,
    customer: {
      ref: document.customerRef,
      provider_customer_id: client?.providerClientId ?? null,
      name: client?.name ?? null,
      tax_id: client?.taxId ?? null,
      email: client?.email ?? null,
      phone: client?.phone ?? null,
    },
  };
}

export type InvoiceDocumentsCalls = {
  claim: (job: ClaimedJob) => Promise<unknown>;
  record: (job: ClaimedJob, result: Record<string, unknown>) => Promise<unknown>;
};

export function createInvoiceDocumentsHandler(deps: {
  calls: InvoiceDocumentsCalls;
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
      return await runPull(job, deadline.signal);
    } finally {
      deadline.done();
    }
  };

  async function runPull(job: ClaimedJob, overall: AbortSignal): ReturnType<JobHandler> {
    const claimed = claimSchema.safeParse(await deps.calls.claim(job));
    if (!claimed.success) return { status: "failed", error: "claim answered an unexpected shape" };
    const answer = claimed.data;
    if ("refused" in answer) {
      if (answer.refused === "stale") return { status: "failed", error: "stale lease" };
      if (answer.refused === "finished") return { status: "done" };
      return { status: "failed", error: `refused ${answer.refused}`, final: true, receipt: { provider: null, errorCode: answer.refused } };
    }
    // the pull was made for this provider; another one offered now never answers for it
    if (answer.provider !== source.name) {
      return finish(await deps.calls.record(job, { ok: false, code: "provider_changed", final: true }));
    }
    // DOC-06: the provider for this business, from the claim's credentials (decrypted in memory, bound to one account)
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
    let page: Awaited<ReturnType<InvoiceProvider["listDocuments"]>> | "timeout" | "unreachable";
    try {
      page = await withDeadline(
        (signal) => provider.listDocuments({ from: answer.from, to: answer.to, cursor: answer.cursor, pageSize: Math.min(answer.page_size, PULL_PAGE_MAX) }, { signal }),
        deps.timeoutMs ?? PROVIDER_TIMEOUT_MS,
        overall,
      );
    } catch {
      page = "unreachable";
    }
    if (page === "timeout" || page === "unreachable") {
      return finish(await deps.calls.record(job, { ok: false, code: page, final: false }));
    }
    if (!page.ok) {
      return finish(await deps.calls.record(job, { ok: false, code: providerFailureCode(page), final: page.kind !== "retry" }));
    }
    const nextCursor = page.nextCursor && page.nextCursor.length <= 500 ? page.nextCursor : null;
    return finish(
      await deps.calls.record(job, {
        ok: true,
        documents: page.documents.slice(0, PULL_PAGE_MAX).map(providerDocumentJson),
        next_cursor: nextCursor,
      }),
    );
  }
}

/** The job's outcome from the record's answer. */
function finish(answer: unknown): Awaited<ReturnType<JobHandler>> {
  const recorded = recordSchema.safeParse(answer);
  if (!recorded.success) return { status: "failed", error: "record answered an unexpected shape" };
  const status = recorded.data.status;
  if (status === "stale") return { status: "failed", error: "stale lease" };
  // nothing was recorded: the queue tries again
  if (status === "pending") return { status: "failed", error: "provider retry" };
  // more (the next page is its own job), waiting (the run's page limit: the next pg_cron run continues), paused (the "to
  // assign" list is full: the pull keeps its cursor and continues once there is room), done, or failed (the pull ended; the
  // record told the people when it had to)
  return { status: "done" };
}

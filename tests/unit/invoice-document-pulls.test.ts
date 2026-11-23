import { beforeEach, describe, expect, it } from "vitest";

import type { ClaimedJob } from "@/features/jobs/registry";
import { createInvoiceDocumentsHandler, providerDocumentJson } from "@/features/invoicing/pull-handler";
import { clearFakeInvoices, createFakeInvoiceProvider, fakeSeedProviderDocument } from "@/features/invoicing/providers/fake";
import type { ProviderDocument } from "@/features/invoicing/providers/types";
import { canStartImport, inboxCustomerLine, parseSyncStatus, pullSummaryText } from "@/features/invoicing/sync";
import { IMPORTED_SHARE_NOTE, lineNote } from "@/features/balances/ledger";
import { IMPORTED_LINE_TEXT, lineNoteText } from "@/features/statements/public";

// DOC-11 / DOC-12: the pull handler hands the provider's page on as the contract's fields only; the fake pages by date.

const job = { id: "11111111-1111-4111-8111-111111111111", lease: "22222222-2222-4222-8222-222222222222", kind: "documents.pull", organization_id: "33333333-3333-4333-8333-333333333333", payload: { pull_id: "44444444-4444-4444-8444-444444444444" }, attempt: 1 } as ClaimedJob;

const seeded = (n: number, date: string): ProviderDocument => ({
  providerDocumentId: `fake_doc_seed_${String(n).padStart(4, "0")}`,
  type: "tax_invoice",
  number: String(9000 + n),
  date,
  totalAgorot: 11800,
  netAgorot: 10000,
  vatAgorot: 1800,
  rateBp: 1800,
  allocation: { status: "allocated", number: "123" },
  customerRef: null,
  client: { providerClientId: "c1", name: "לקוח", taxId: "000000018", email: "a@example.com", phone: null },
});

const claim = (extra: Record<string, unknown> = {}) => ({ pull_id: job.payload.pull_id, kind: "pull", provider: "fake", from: "2026-11-01", to: "2026-11-30", cursor: null, page_size: 2, ...extra });

describe("the fake provider's pages (DOC-11)", () => {
  beforeEach(() => clearFakeInvoices());

  it("lists by date range, in a stable order, with an offset cursor", async () => {
    for (let i = 1; i <= 5; i++) fakeSeedProviderDocument(seeded(i, i === 5 ? "2026-12-05" : "2026-11-0" + i));
    const provider = createFakeInvoiceProvider();
    const first = await provider.listDocuments({ from: "2026-11-01", to: "2026-11-30", cursor: null, pageSize: 3 });
    expect(first.ok && first.documents.map((d) => d.number)).toEqual(["9001", "9002", "9003"]);
    expect(first.ok && first.nextCursor).toBe("3");
    const second = await provider.listDocuments({ from: "2026-11-01", to: "2026-11-30", cursor: "3", pageSize: 3 });
    expect(second.ok && second.documents.map((d) => d.number)).toEqual(["9004"]);
    expect(second.ok && second.nextCursor).toBeNull();
  });
});

describe("the documents.pull handler", () => {
  beforeEach(() => clearFakeInvoices());

  it("asks one page of the claimed range and records it with the next cursor", async () => {
    for (let i = 1; i <= 3; i++) fakeSeedProviderDocument(seeded(i, "2026-11-0" + i));
    const recorded: Record<string, unknown>[] = [];
    const handler = createInvoiceDocumentsHandler({
      provider: createFakeInvoiceProvider(),
      calls: { claim: async () => claim(), record: async (_job, result) => (recorded.push(result), { status: "more" }) },
    });
    expect(await handler(job)).toEqual({ status: "done" });
    expect(recorded).toHaveLength(1);
    const documents = recorded[0].documents as Record<string, unknown>[];
    expect(documents).toHaveLength(2);
    expect(recorded[0].next_cursor).toBe("2");
    expect(documents[0]).toEqual({
      provider_document_id: "fake_doc_seed_0001",
      type: "tax_invoice",
      number: "9001",
      date: "2026-11-01",
      due_date: null,
      total_agorot: 11800,
      net_agorot: 10000,
      vat_agorot: 1800,
      rate_bp: 1800,
      allocation_number: "123",
      request_ref: null,
      customer: { ref: null, provider_customer_id: "c1", name: "לקוח", tax_id: "000000018", email: "a@example.com", phone: null },
    });
  });

  it("a provider failure is recorded: retryable or final; a timeout retries", async () => {
    const results: Record<string, unknown>[] = [];
    const record = async (_job: ClaimedJob, result: Record<string, unknown>) => (results.push(result), { status: "pending" });
    const failing = createInvoiceDocumentsHandler({ provider: createFakeInvoiceProvider({ failList: () => ({ ok: false, kind: "auth", code: "bad_key" }) }), calls: { claim: async () => claim(), record } });
    expect(await failing(job)).toEqual({ status: "failed", error: "provider retry" });
    expect(results[0]).toMatchObject({ ok: false, final: true });
    expect(String(results[0].code)).toMatch(/^auth/);
    const provider = createFakeInvoiceProvider();
    const slow = createInvoiceDocumentsHandler({
      provider: { ...provider, listDocuments: () => new Promise(() => undefined) },
      calls: { claim: async () => claim(), record },
      timeoutMs: 5,
    });
    await slow(job);
    expect(results[1]).toEqual({ ok: false, code: "timeout", final: false });
  });

  it("a refused or finished claim asks the provider nothing", async () => {
    let asked = 0;
    const provider = createFakeInvoiceProvider();
    const counting = { ...provider, listDocuments: async (...args: Parameters<typeof provider.listDocuments>) => (asked++, provider.listDocuments(...args)) };
    const record = async () => ({ status: "done" });
    expect(await createInvoiceDocumentsHandler({ provider: counting, calls: { claim: async () => ({ refused: "finished" }), record } })(job)).toEqual({ status: "done" });
    expect(await createInvoiceDocumentsHandler({ provider: counting, calls: { claim: async () => ({ refused: "stale" }), record } })(job)).toMatchObject({ status: "failed" });
    expect(await createInvoiceDocumentsHandler({ provider: counting, calls: { claim: async () => ({ refused: "invoice:not_connected" }), record } })(job)).toMatchObject({ status: "failed", final: true });
    expect(await createInvoiceDocumentsHandler({ provider: counting, calls: { claim: async () => claim({ provider: "other" }), record } })(job)).toEqual({ status: "done" });
    expect(await createInvoiceDocumentsHandler({ provider: counting, calls: { claim: async () => ({ weird: true }), record } })(job)).toMatchObject({ status: "failed" });
    expect(asked).toBe(0);
  });

  it("a document this system issued carries its request id; nothing else of ours", () => {
    const json = providerDocumentJson({ ...seeded(1, "2026-11-01"), requestRef: "req-1", customerRef: "contact:abc", client: null });
    expect(json.request_ref).toBe("req-1");
    expect(json.customer).toEqual({ ref: "contact:abc", provider_customer_id: null, name: null, tax_id: null, email: null, phone: null });
  });
});

describe("the sync card (DOC-11 / DOC-12)", () => {
  it("reads the definer's answer and refuses anything malformed", () => {
    expect(parseSyncStatus(null).allowed).toBe(false);
    expect(parseSyncStatus({ allowed: false }).allowed).toBe(false);
    const status = parseSyncStatus({
      allowed: true,
      last_pull: { status: "done", at: "2026-11-20T10:00:00Z", recorded: 3, to_assign: 1, error_code: null },
      import: { status: "failed", at: "2026-11-20T10:00:00Z", from: "2025-11-20", to: "2026-11-20", fetched: 9, recorded: 2, to_assign: 0, skipped: 7, error_code: "auth:x" },
      open_inbox: 4,
    });
    expect(status.openInbox).toBe(4);
    expect(status.import?.fetched).toBe(9);
    expect(canStartImport(status)).toBe(true);
    expect(canStartImport({ ...status, import: { ...status.import!, status: "done" } })).toBe(false);
    expect(pullSummaryText(status.lastPull!)).toBe("נקלטו 3 מסמכים, 1 מחכים לשיוך.");
    expect(pullSummaryText(status.import!)).toContain("הספק לא קיבל את פרטי החיבור");
    expect(inboxCustomerLine({ customerName: "דנה", customerTaxId: null, customerEmail: "d@example.com", customerPhone: " " })).toBe("דנה · d@example.com");
  });
  it("review item 3: a paused pull and malformed documents say so", () => {
    const status = parseSyncStatus({
      allowed: true,
      last_pull: { status: "open", at: "2026-11-20T10:00:00Z", recorded: 1, to_assign: 0, error_code: null, paused: true, invalid: 2 },
      import: null,
      open_inbox: 2000,
    });
    expect(status.lastPull).toMatchObject({ paused: true, invalid: 2 });
    expect(pullSummaryText(status.lastPull!)).toContain("רשימת המסמכים לשיוך מלאה");
    expect(pullSummaryText(status.lastPull!)).toContain("2 מסמכים לא נקלטו");
    expect(pullSummaryText({ ...status.lastPull!, paused: false, invalid: 0, status: "done" })).toBe("נקלטו 1 מסמכים.");
  });
});

describe("review item 1: an imported document on the statement and the ledger", () => {
  it("is marked and says it is out of the totals", () => {
    expect(lineNoteText({ imported: true, overdueDays: 0 })).toBe(IMPORTED_LINE_TEXT);
    expect(lineNoteText({ imported: false, overdueDays: 3 })).toBe("באיחור של 3 ימים");
    expect(lineNoteText({ imported: false, overdueDays: 0 })).toBeNull();
    const line = { kind: "document" as const, id: "x", date: "2026-01-01", type: "tax_invoice", label: "1", status: "active", invoice_number: null, proforma_number: null, amount: 100, debit: 0, credit: 0 };
    expect(lineNote({ ...line, imported: true })).toBe("מיובא, לא נספר ביתרה");
    expect(lineNote(line)).toBeNull();
    // delta review: the part of a payment allocated to an imported document
    const payment = { ...line, kind: "payment" as const, type: "cash", label: null, status: "confirmed", amount: 1000, credit: 300 };
    expect(lineNote({ ...payment, imported_share: 700 })).toBe(IMPORTED_SHARE_NOTE);
    expect(lineNote({ ...payment, credit: 1000 })).toBeNull();
    // partly refunded (900 counted) and 700 of it on an imported document: both notes
    expect(lineNote({ ...payment, credit: 200, imported_share: 700 })).toBe(`הוחזר חלקית, נספר רק מה שנשאר · ${IMPORTED_SHARE_NOTE}`);
  });
});

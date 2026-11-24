// TEMP-DOC06-PROBE (owner (500) א): the platform owner's Morning sandbox probe against a fetch stub. No real key and no
// network. Remove with the probe after DOC-06 sandbox checks are verified.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

import { beforeEach, describe, expect, it } from "vitest";

import { pdfFacts, probeSandboxAllowed, runMorningProbeSteps } from "@/features/invoicing/probe/morning-probe";
import { PROBE_STEPS } from "@/features/invoicing/probe/probe-texts";
import { clearMorningTokens, createMorningInvoiceProvider } from "@/features/invoicing/providers/morning";
import { morningAccountRef } from "@/features/invoicing/providers/morning-api";
import { MORNING_PRODUCTION_BASE, MORNING_SANDBOX_BASE } from "@/features/invoicing/providers/morning-env";

import R from "./fixtures/morning/responses.json";

const BASE = MORNING_SANDBOX_BASE;
const TOKEN_URL = "https://api.sandbox.morning.dev/idp/v1/oauth/token";
const PDF_URL = "https://files.sandbox.example/doc.pdf";
const CREDS = { id: "key-id-constructed", secret: "key-secret-constructed-XYZ" };

type Call = { method: string; url: string; headers: Record<string, string>; body: unknown };

function samplePdf(text: string): Uint8Array {
  const stream = deflateSync(Buffer.from(`BT (${text}) Tj ET`, "latin1"));
  return new Uint8Array(
    Buffer.concat([
      Buffer.from("%PDF-1.4\n1 0 obj << /Type /Page >> endobj\n2 0 obj << /Length 9 /Filter /FlateDecode >>\nstream\n", "latin1"),
      stream,
      Buffer.from("\nendstream\nendobj\n%%EOF", "latin1"),
    ]),
  );
}

function morningStub(options: { receiptNeedsAccount: boolean; deleteRefused: boolean }) {
  const calls: Call[] = [];
  const docs = new Map<string, Record<string, unknown>>();
  let next = 1;
  const reply = (status: number, json?: unknown) => new Response(json === undefined ? "" : JSON.stringify(json), { status });
  const fetchStub = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = {
      method: init?.method ?? "GET",
      url: String(input),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const path = call.url.startsWith(BASE) ? call.url.slice(BASE.length) : call.url;
    if (call.method === "POST" && call.url === TOKEN_URL) return reply(200, R.token);
    if (call.method === "GET" && path === "/businesses/me") return reply(200, R.business);
    if (call.method === "POST" && path === "/clients") return reply(201, { id: "cli-probe-1", name: "x", accountingKey: "mexuz-probe", active: true });
    if (call.method === "POST" && path === "/documents") {
      const body = call.body as Record<string, unknown>;
      const payment = (body.payment as Record<string, unknown>[] | undefined)?.[0];
      if (body.type === 400 && options.receiptNeedsAccount && payment && payment.bankAccount === undefined) {
        return reply(400, { errorCode: 2403, errorMessage: "חסר מספר חשבון", secretish: "never shown" });
      }
      const id = `doc-probe-${next++}`;
      docs.set(id, {
        id,
        type: body.type,
        number: 1000 + next,
        amount: 1.18,
        vat: 0.18,
        vatType: 0,
        remarks: body.remarks,
        client: { id: "cli-probe-1", name: "לקוח בדיקה Mexuz", emails: [] },
        payment: body.type === 400 ? [{ type: 2, name: "צ׳ק", price: 1.18, bankName: "בנק הפועלים", bankBranch: "001", chequeNum: "1001" }] : [],
      });
      return reply(201, { id, number: 1000 + next, type: body.type, vatRate: 0.18 });
    }
    const links = /^\/documents\/([^/]+)\/download\/links$/.exec(path);
    if (call.method === "GET" && links) return reply(200, { he: PDF_URL, origin: PDF_URL });
    const doc = /^\/documents\/([^/]+)$/.exec(path);
    if (call.method === "GET" && doc && docs.has(doc[1])) return reply(200, docs.get(doc[1]));
    if (call.method === "GET" && call.url === PDF_URL) return new Response(Buffer.from(samplePdf("Mexuz: 1234")), { status: 200 });
    if (call.method === "DELETE" && path === "/clients/cli-probe-1") return options.deleteRefused ? reply(400, { errorCode: 1110, errorMessage: "יש מסמכים" }) : reply(200, {});
    if (call.method === "PUT" && path === "/clients/cli-probe-1") return reply(200, { id: "cli-probe-1", active: false });
    return reply(404, { errorCode: 404 });
  }) as typeof fetch;
  const provider = createMorningInvoiceProvider({
    base: BASE,
    environment: "sandbox",
    credentials: CREDS,
    expectedAccountRef: morningAccountRef("sandbox", R.business.id),
    cacheKey: "probe-test",
    fetch: fetchStub,
  });
  return { calls, provider };
}

const RUN = { today: "2026-11-24", invoiceRef: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", receiptRef: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" };

beforeEach(() => clearMorningTokens());

describe("TEMP-DOC06-PROBE: only against the sandbox", () => {
  it("refuses unless MORNING_API_BASE is set to the sandbox base (unset, production, another host)", () => {
    expect(probeSandboxAllowed({})).toBe(false);
    expect(probeSandboxAllowed({ MORNING_API_BASE: "" })).toBe(false);
    expect(probeSandboxAllowed({ MORNING_API_BASE: MORNING_PRODUCTION_BASE })).toBe(false);
    expect(probeSandboxAllowed({ MORNING_API_BASE: BASE, MORNING_ENVIRONMENT: "production" })).toBe(false);
    expect(probeSandboxAllowed({ MORNING_API_BASE: "https://evil.example/api/v1" })).toBe(false);
    expect(probeSandboxAllowed({ MORNING_API_BASE: BASE })).toBe(true);
    expect(probeSandboxAllowed({ MORNING_API_BASE: `${BASE}/`, MORNING_ENVIRONMENT: "sandbox" })).toBe(true);
  });

  it("the raw call takes only the probe's paths", async () => {
    const s = morningStub({ receiptNeedsAccount: false, deleteRefused: false });
    expect(await s.provider.probeRequest("GET", "/businesses/me", undefined)).toEqual({ ok: false, kind: "refused", code: "bad_id" });
    expect(await s.provider.probeRequest("GET", "/documents/../x", undefined)).toEqual({ ok: false, kind: "refused", code: "bad_id" });
    expect(await s.provider.probeDownload("http://files.example/a.pdf")).toEqual({ ok: false, kind: "refused", code: "bad_id" });
    expect(s.calls).toHaveLength(0);
  });
});

describe("TEMP-DOC06-PROBE: the steps", () => {
  it("a cheque without bankAccount refused, retried with one; the client deleted when Morning allows", async () => {
    const s = morningStub({ receiptNeedsAccount: true, deleteRefused: false });
    const report = await runMorningProbeSteps(s.provider, RUN);
    const by = Object.fromEntries(report.steps.map((step) => [step.key, step]));
    expect(report.steps.map((step) => step.key).sort()).toEqual([...PROBE_STEPS].sort());
    expect(by.client_create).toMatchObject({ outcome: "ok", status: 201 });
    expect(by.invoice).toMatchObject({ outcome: "ok", status: 201 });
    expect(by.receipt).toMatchObject({ outcome: "refused", status: 400 });
    // Morning's own error fields only, never the rest of the body
    expect(by.receipt.fields).toEqual([["errorCode", "2403"], ["errorMessage", "חסר מספר חשבון"]]);
    expect(by.receipt_retry).toMatchObject({ outcome: "ok", status: 201 });
    expect(by.receipt_read.fields).toContainEqual(["payment[1].bankName", "בנק הפועלים"]);
    expect(by.invoice_read.fields).toContainEqual(["client.accountingKey חזר?", "לא"]);
    expect(by.invoice_read.fields).toContainEqual(["remarks", `Mexuz: ${RUN.invoiceRef}`]);
    expect(by.invoice_pdf.fields).toContainEqual(['"Mexuz:" בטקסט הגולמי', "נמצא"]);
    expect(by.client_delete).toMatchObject({ outcome: "ok" });
    expect(by.client_deactivate).toMatchObject({ outcome: "skipped" });
    expect(report.clientId).toBe("cli-probe-1");
    expect(report.documentIds).toHaveLength(2);
    expect(report.pdfLinks.map((l) => l.label)).toEqual(["חשבונית", "קבלה"]);

    const posts = s.calls.filter((c) => c.method === "POST" && c.url === `${BASE}/documents`).map((c) => c.body as Record<string, unknown>);
    expect(posts[0]).toMatchObject({ type: 305, remarks: `Mexuz: ${RUN.invoiceRef}`, income: [{ quantity: 1, price: 1, vatType: 0 }] });
    expect((posts[1].payment as unknown[])[0]).toEqual({ type: 2, date: RUN.today, price: 1.18, currency: "ILS", chequeNum: "1001", bankName: "12", bankBranch: "001" });
    expect((posts[2].payment as Record<string, unknown>[])[0].bankAccount).toBe("123456");
    expect(posts[1]).toMatchObject({ type: 400, linkedDocumentIds: ["doc-probe-1"], linkType: "link" });

    // the PDF link gets no key, no token; nothing shown carries the token or the secret
    const pdfCalls = s.calls.filter((c) => c.url === PDF_URL);
    expect(pdfCalls.length).toBe(2);
    for (const call of pdfCalls) expect(call.headers).toEqual({});
    const shown = JSON.stringify(report);
    expect(shown).not.toContain(R.token.access_token);
    expect(shown).not.toContain(CREDS.secret);
    expect(shown).not.toContain("never shown");
  });

  it("a client Morning will not delete (it has documents) is deactivated", async () => {
    const s = morningStub({ receiptNeedsAccount: false, deleteRefused: true });
    const report = await runMorningProbeSteps(s.provider, RUN);
    const by = Object.fromEntries(report.steps.map((step) => [step.key, step]));
    expect(by.receipt).toMatchObject({ outcome: "ok" });
    expect(by.receipt.fields).toContainEqual(["Morning קיבל צ'ק בלי מספר חשבון", "כן"]);
    expect(by.receipt_retry).toMatchObject({ outcome: "skipped" });
    expect(by.client_delete).toMatchObject({ outcome: "refused", status: 400 });
    expect(by.client_deactivate).toMatchObject({ outcome: "ok", status: 200 });
    expect(s.calls.find((c) => c.method === "PUT")?.body).toEqual({ name: "לקוח בדיקה Mexuz", active: false });
  });

  it("an aborted run sends nothing more", async () => {
    const s = morningStub({ receiptNeedsAccount: false, deleteRefused: false });
    const controller = new AbortController();
    controller.abort();
    const report = await runMorningProbeSteps(s.provider, { ...RUN, signal: controller.signal });
    expect(report.steps.find((step) => step.key === "client_create")?.outcome).toBe("aborted");
    expect(s.calls).toHaveLength(0);
  });

  it("pdfFacts reads size, header and an ASCII 'Mexuz:' in a deflated stream", () => {
    const facts = Object.fromEntries(pdfFacts(samplePdf("Mexuz: x")));
    expect(facts["PDF תקין בתחילתו"]).toBe("כן");
    expect(facts["עמודים (ספירה גסה)"]).toBe("1");
    expect(facts['"Mexuz:" בטקסט הגולמי']).toBe("נמצא");
    expect(Object.fromEntries(pdfFacts(samplePdf("other")))['"Mexuz:" בטקסט הגולמי']).toMatch(/^לא נמצא/);
  });
});

describe("TEMP-DOC06-PROBE: no new service-key use", () => {
  it("the stored key is reached only through test-server.ts's claim; the probe's files are tagged for removal", () => {
    const read = (file: string) => readFileSync(join(process.cwd(), file), "utf8");
    for (const file of [
      "src/app/admin/morning-probe/page.tsx",
      "src/features/invoicing/probe/morning-probe.ts",
      "src/features/invoicing/probe/probe-texts.ts",
      "src/features/invoicing/probe/probe-actions.ts",
      "src/features/invoicing/probe/components/probe-form.tsx",
      "src/features/invoicing/test-server.ts",
      "src/features/invoicing/providers/morning.ts",
      "supabase/migrations/20261006021370_morning_probe_log.sql",
    ]) {
      expect(read(file)).toContain("TEMP-DOC06-PROBE");
    }
    for (const file of ["src/features/invoicing/probe/morning-probe.ts", "src/features/invoicing/probe/probe-actions.ts", "src/app/admin/morning-probe/page.tsx"]) {
      expect(read(file)).not.toMatch(/supabase\/service|createServiceClient|SUPABASE_SERVICE/);
    }
    const action = read("src/features/invoicing/probe/probe-actions.ts");
    // the database confirms the platform owner (start line) before the key is touched
    expect(action.indexOf('p_phase: "start"')).toBeGreaterThan(0);
    expect(action.indexOf('p_phase: "start"')).toBeLessThan(action.indexOf("await runMorningSandboxProbe("));
    expect(read("src/features/invoicing/test-server.ts").match(/supabase\.rpc\("([a-z_]+)"/g)).toEqual([
      'supabase.rpc("invoice_provider_test_claim"',
      'supabase.rpc("invoice_provider_test_finish"',
    ]);
  });
});

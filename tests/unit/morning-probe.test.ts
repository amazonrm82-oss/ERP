// TEMP-DOC06-PROBE (owner (500) א): the platform owner's Morning sandbox probe against a fetch stub. No real key and no
// network. Remove with the probe after DOC-06 sandbox checks are verified.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

import { beforeEach, describe, expect, it } from "vitest";

import { CLIENT_KEPT_TEXT, clientHasDocuments, markerPaths, pdfFacts, PROBE_BANK_NAME, PROBE_CANDIDATE_FIELDS, probeCandidateMarkers, probeSandboxAllowed, runMorningProbeSteps } from "@/features/invoicing/probe/morning-probe";
import { PROBE_STEPS } from "@/features/invoicing/probe/probe-texts";
import { clearMorningTokens, createMorningInvoiceProvider, PROBE_PDF_MAX_BYTES, probeCallAllowed, probeHostAllowed } from "@/features/invoicing/providers/morning";
import { morningAccountRef } from "@/features/invoicing/providers/morning-api";
import { MORNING_PRODUCTION_BASE, MORNING_SANDBOX_BASE } from "@/features/invoicing/providers/morning-env";

import R from "./fixtures/morning/responses.json";

const BASE = MORNING_SANDBOX_BASE;
const TOKEN_URL = "https://api.sandbox.morning.dev/idp/v1/oauth/token";
const PDF_URL = "https://files.sandbox.morning.dev/doc.pdf";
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

function morningStub(options: {
  receiptNeedsAccount: boolean;
  deleteRefused: boolean;
  deleteCode?: number;
  /** candidate fields Morning keeps on a document (others dropped) */
  keeps?: string[];
  /** refuse a cheque whose bankName is not digits */
  bankNameCodeOnly?: boolean;
  /** refuse a document carrying this field */
  refuseField?: string;
}) {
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
      if (payment && options.bankNameCodeOnly && !/^\d+$/.test(String(payment.bankName))) return reply(400, { errorCode: 2444, errorMessage: "בנק לא תקין" });
      if (options.refuseField && body[options.refuseField] !== undefined) return reply(400, { errorCode: 1001, errorMessage: "שדה לא מוכר" });
      const kept = Object.fromEntries((options.keeps ?? []).filter((field) => body[field] !== undefined).map((field) => [field, body[field]]));
      const id = `doc-probe-${next++}`;
      docs.set(id, {
        id,
        type: body.type,
        number: 1000 + next,
        amount: 1.18,
        vat: 0.18,
        vatType: 0,
        remarks: body.remarks,
        ...kept,
        client: { id: "cli-probe-1", name: "לקוח בדיקה Mexuz", emails: [] },
        payment: body.type === 400 ? [{ type: 2, name: "צ׳ק", price: 1.18, bankName: `בנק ${String(payment?.bankName)}`, bankBranch: "001", chequeNum: payment?.chequeNum }] : [],
      });
      return reply(201, { id, number: 1000 + next, type: body.type, vatRate: 0.18 });
    }
    const links = /^\/documents\/([^/]+)\/download\/links$/.exec(path);
    if (call.method === "GET" && links) return reply(200, { he: PDF_URL, origin: PDF_URL });
    const doc = /^\/documents\/([^/]+)$/.exec(path);
    if (call.method === "GET" && doc && docs.has(doc[1])) return reply(200, docs.get(doc[1]));
    if (call.method === "GET" && call.url === PDF_URL) return new Response(Buffer.from(samplePdf("Mexuz: 1234")), { status: 200 });
    if (call.method === "DELETE" && path === "/clients/cli-probe-1") return options.deleteRefused ? reply(400, { errorCode: options.deleteCode ?? 1110, errorMessage: "יש מסמכים" }) : reply(200, {});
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

  it("L6: exact (method, path shape) pairs only", () => {
    for (const [method, path] of [
      ["POST", "/clients"],
      ["PUT", "/clients/cli-1"],
      ["DELETE", "/clients/cli-1"],
      ["POST", "/documents"],
      ["GET", "/documents/doc-1"],
      ["GET", "/documents/doc-1/download/links"],
    ]) {
      expect(probeCallAllowed(method, path)).toBe(true);
    }
    for (const [method, path] of [
      ["GET", "/clients"],
      ["DELETE", "/documents/doc-1"],
      ["PUT", "/documents/doc-1"],
      ["POST", "/documents/doc-1"],
      ["POST", "/clients/cli-1"],
      ["GET", "/clients/cli-1/download/links"],
      ["DELETE", "/clients"],
      ["GET", "/documents/search"],
      ["POST", "/documents/doc-1/download/links"],
    ]) {
      expect(probeCallAllowed(method, path), `${method} ${path}`).toBe(method === "GET" && path === "/documents/search");
    }
  });
});

describe("TEMP-DOC06-PROBE: the PDF download (review M1)", () => {
  type Hop = { status: number; location?: string; body?: Uint8Array | ReadableStream<Uint8Array>; length?: number };
  function downloader(hops: Record<string, Hop>) {
    const urls: string[] = [];
    const inits: RequestInit[] = [];
    const fetchStub = (async (input: RequestInfo | URL, init?: RequestInit) => {
      urls.push(String(input));
      inits.push(init ?? {});
      const hop = hops[String(input)];
      if (!hop) return new Response("", { status: 404 });
      const headers = new Headers();
      if (hop.location) headers.set("location", hop.location);
      if (hop.length !== undefined) headers.set("content-length", String(hop.length));
      return new Response(hop.body === undefined ? null : (hop.body as BodyInit), { status: hop.status, headers });
    }) as typeof fetch;
    const provider = createMorningInvoiceProvider({ base: BASE, environment: "sandbox", credentials: CREDS, expectedAccountRef: null, cacheKey: "dl", fetch: fetchStub });
    return { urls, inits, provider };
  }

  it("allows Morning's domains and their subdomains only, on a dot boundary", () => {
    for (const host of ["greeninvoice.co.il", "files.greeninvoice.co.il", "morning.co", "api.morning.co", "a.b.morning.dev", "MORNING.DEV"]) {
      expect(probeHostAllowed(host), host).toBe(true);
    }
    for (const host of ["evilmorning.co", "notgreeninvoice.co.il", "morning.co.evil.com", "morning.com", "morning.dev.example", "example.com"]) {
      expect(probeHostAllowed(host), host).toBe(false);
    }
  });

  it("any other host: nothing fetched, the hostname only is reported", async () => {
    const d = downloader({});
    expect(await d.provider.probeDownload("https://evilmorning.co/x.pdf?secret=1")).toEqual({ status: null, bytes: null, note: "host not allowed: evilmorning.co" });
    expect(d.urls).toHaveLength(0);
  });

  it("follows redirects by hand: each Location judged again (host and https), at most 3 hops", async () => {
    const pdf = samplePdf("x");
    const ok = downloader({
      "https://a.morning.dev/1": { status: 302, location: "/2" },
      "https://a.morning.dev/2": { status: 301, location: "https://b.greeninvoice.co.il/3" },
      "https://b.greeninvoice.co.il/3": { status: 200, body: pdf },
    });
    const got = await ok.provider.probeDownload("https://a.morning.dev/1");
    expect(got).toMatchObject({ status: 200 });
    expect((got as { bytes: Uint8Array }).bytes.byteLength).toBe(pdf.byteLength);
    for (const init of ok.inits) expect(init.redirect).toBe("manual");

    const off = downloader({ "https://a.morning.dev/1": { status: 302, location: "https://attacker.example/x" } });
    expect(await off.provider.probeDownload("https://a.morning.dev/1")).toEqual({ status: null, bytes: null, note: "host not allowed: attacker.example" });
    expect(off.urls).toEqual(["https://a.morning.dev/1"]);

    const plain = downloader({ "https://a.morning.dev/1": { status: 302, location: "http://a.morning.dev/2" } });
    expect(await plain.provider.probeDownload("https://a.morning.dev/1")).toEqual({ ok: false, kind: "refused", code: "bad_id" });
    expect(plain.urls).toHaveLength(1);

    const loop = downloader({
      "https://a.morning.dev/1": { status: 302, location: "/2" },
      "https://a.morning.dev/2": { status: 302, location: "/3" },
      "https://a.morning.dev/3": { status: 302, location: "/4" },
      "https://a.morning.dev/4": { status: 302, location: "/5" },
      "https://a.morning.dev/5": { status: 200, body: pdf },
    });
    expect(await loop.provider.probeDownload("https://a.morning.dev/1")).toEqual({ status: null, bytes: null, note: "more than 3 redirects" });
    expect(loop.urls).toHaveLength(4);
  });

  it("reads the body as a stream and stops past 10 MB, also without a content-length", async () => {
    let pulled = 0;
    const chunk = new Uint8Array(1024 * 1024);
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(chunk);
      },
    });
    const d = downloader({ "https://a.morning.dev/big": { status: 200, body: endless } });
    expect(await d.provider.probeDownload("https://a.morning.dev/big")).toEqual({ status: 200, bytes: null, note: "larger than 10 MB" });
    expect(pulled).toBeLessThanOrEqual(13);
    expect(PROBE_PDF_MAX_BYTES).toBe(10 * 1024 * 1024);

    const declared = downloader({ "https://a.morning.dev/big": { status: 200, body: new Uint8Array(10), length: PROBE_PDF_MAX_BYTES + 1 } });
    expect(await declared.provider.probeDownload("https://a.morning.dev/big")).toEqual({ status: 200, bytes: null, note: "larger than 10 MB" });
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
    expect(by.receipt_read.fields).toContainEqual(["payment[1].bankName", "בנק 12"]);
    expect(by.invoice_read.fields).toContainEqual(["client.accountingKey חזר?", "לא"]);
    expect(by.invoice_read.fields).toContainEqual(["remarks", `Mexuz: ${RUN.invoiceRef}`]);
    expect(by.invoice_pdf.fields).toContainEqual(['"Mexuz:" בטקסט הגולמי', "נמצא"]);
    expect(by.client_delete).toMatchObject({ outcome: "ok" });
    expect(by.client_deactivate).toMatchObject({ outcome: "skipped" });
    expect(report.clientId).toBe("cli-probe-1");
    expect(report.documentIds).toHaveLength(4);
    expect(report.pdfLinks.map((l) => l.label)).toEqual(["חשבונית", "קבלה", "חשבונית שלישית"]);

    const posts = s.calls.filter((c) => c.method === "POST" && c.url === `${BASE}/documents`).map((c) => c.body as Record<string, unknown>);
    expect(posts[0]).toMatchObject({ type: 305, remarks: `Mexuz: ${RUN.invoiceRef}`, income: [{ quantity: 1, price: 1, vatType: 0 }] });
    expect((posts[1].payment as unknown[])[0]).toEqual({ type: 2, date: RUN.today, price: 1.18, currency: "ILS", chequeNum: "1001", bankName: "12", bankBranch: "001" });
    expect((posts[2].payment as Record<string, unknown>[])[0].bankAccount).toBe("123456");
    expect(posts[1]).toMatchObject({ type: 400, linkedDocumentIds: ["doc-probe-1"], linkType: "link" });

    // the PDF link gets no key, no token; nothing shown carries the token or the secret
    const pdfCalls = s.calls.filter((c) => c.url === PDF_URL);
    expect(pdfCalls.length).toBe(3);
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

  it("a client Morning will not delete because it has documents (2203 / 1016): deactivated, reported as such, not an error", async () => {
    for (const code of [2203, 1016]) {
      clearMorningTokens();
      const s = morningStub({ receiptNeedsAccount: false, deleteRefused: true, deleteCode: code });
      const report = await runMorningProbeSteps(s.provider, RUN);
      const by = Object.fromEntries(report.steps.map((step) => [step.key, step]));
      expect(by.client_delete).toMatchObject({ outcome: "skipped", status: 400 });
      expect(by.client_delete.fields).toContainEqual(["תוצאה", CLIENT_KEPT_TEXT]);
      expect(CLIENT_KEPT_TEXT).toBe("הושבת (לא ניתן למחוק לקוח עם מסמכים)");
      expect(by.client_deactivate).toMatchObject({ outcome: "ok", status: 200 });
      expect(s.calls.find((c) => c.method === "PUT")?.body).toEqual({ name: "לקוח בדיקה Mexuz", active: false });
    }
    expect(clientHasDocuments({ status: 400, json: { errorCode: "2203" } })).toBe(true);
    expect(clientHasDocuments({ status: 400, json: { errorCode: 1110 } })).toBe(false);
    expect(clientHasDocuments({ status: 404, json: { errorCode: 2203 } })).toBe(false);
    expect(clientHasDocuments({ status: 400, json: null })).toBe(false);
  });

  it("(ז) a receipt with the bank's Hebrew name and an account; what bankName came back as; a refusal shows Morning's code", async () => {
    let s = morningStub({ receiptNeedsAccount: true, deleteRefused: false });
    let by = Object.fromEntries((await runMorningProbeSteps(s.provider, RUN)).steps.map((step) => [step.key, step]));
    expect(PROBE_BANK_NAME).toBe("בנק הפועלים");
    const sent = s.calls
      .filter((c) => c.method === "POST" && c.url === `${BASE}/documents`)
      .map((c) => c.body as Record<string, unknown>)
      .find((b) => (b.payment as Record<string, unknown>[] | undefined)?.[0]?.chequeNum === "1002");
    expect((sent?.payment as unknown[])[0]).toEqual({
      type: 2, date: RUN.today, price: 1.18, currency: "ILS", chequeNum: "1002", bankName: "בנק הפועלים", bankBranch: "001", bankAccount: "123456",
    });
    expect(sent?.linkedDocumentIds).toBeUndefined();
    expect(by.receipt_name).toMatchObject({ outcome: "ok", status: 201 });
    expect(by.receipt_name_read.fields).toContainEqual(["payment[1].bankName", "בנק בנק הפועלים"]);

    clearMorningTokens();
    s = morningStub({ receiptNeedsAccount: true, deleteRefused: false, bankNameCodeOnly: true });
    by = Object.fromEntries((await runMorningProbeSteps(s.provider, RUN)).steps.map((step) => [step.key, step]));
    expect(by.receipt_name).toMatchObject({ outcome: "refused", status: 400, fields: [["errorCode", "2444"], ["errorMessage", "בנק לא תקין"]] });
    expect(by.receipt_name_read).toMatchObject({ outcome: "skipped" });
  });

  it("(ח) a third invoice with candidate unprinted fields and no remarks: each one kept or not, or Morning's refusal", async () => {
    const markers = probeCandidateMarkers(RUN.invoiceRef);
    expect(new Set(Object.values(markers)).size).toBe(4);
    expect(markers.accountingKey).toBe("MXAKAAAAAA");
    let s = morningStub({ receiptNeedsAccount: false, deleteRefused: false, keeps: ["externalId", "reference"] });
    let by = Object.fromEntries((await runMorningProbeSteps(s.provider, RUN)).steps.map((step) => [step.key, step]));
    const sent = s.calls.map((c) => c.body as Record<string, unknown> | undefined).find((b) => b?.externalId !== undefined);
    expect(sent).toMatchObject({ type: 305, ...markers, income: [{ quantity: 1, price: 1, vatType: 0 }] });
    expect(sent && "remarks" in sent).toBe(false);
    expect(by.invoice_fields).toMatchObject({ outcome: "ok", status: 201 });
    const read = Object.fromEntries(by.invoice_fields_read.fields);
    expect(read.accountingKey).toBe("לא חזר");
    expect(read.externalId).toBe("נשמר (אותו ערך)");
    expect(read.reference).toBe("נשמר (אותו ערך)");
    expect(read.internalRemarks).toBe("לא חזר");
    expect(read["externalId: איפה הסימון בתשובה"]).toBe("externalId");
    expect(read.remarks).toBe("(אין שדה)");
    expect(by.invoice_fields_pdf).toMatchObject({ outcome: "ok" });
    for (const field of PROBE_CANDIDATE_FIELDS) expect(read[field]).toBeDefined();

    clearMorningTokens();
    s = morningStub({ receiptNeedsAccount: false, deleteRefused: false, refuseField: "internalRemarks" });
    by = Object.fromEntries((await runMorningProbeSteps(s.provider, RUN)).steps.map((step) => [step.key, step]));
    expect(by.invoice_fields).toMatchObject({ outcome: "refused", status: 400, fields: [["errorCode", "1001"], ["errorMessage", "שדה לא מוכר"]] });
    expect(by.invoice_fields_read).toMatchObject({ outcome: "skipped" });
    expect(by.invoice_fields_pdf).toMatchObject({ outcome: "skipped" });

    expect(markerPaths({ a: [{ b: "x MXAK1 y" }], c: "MXAK1" }, "MXAK1")).toEqual(["a[0].b", "c"]);
  });

  it("L1: when the steps run out of time, the test client's clean-up is still tried with the time left, and says so", async () => {
    const s = morningStub({ receiptNeedsAccount: false, deleteRefused: true });
    const steps = new AbortController();
    const cleanup = new AbortController();
    // the steps' time ends right after the test client was made
    const client: typeof s.provider = Object.assign(Object.create(s.provider), {
      probeRequest: async (...args: Parameters<typeof s.provider.probeRequest>) => {
        const answer = await s.provider.probeRequest(...args);
        if (args[0] === "POST" && args[1] === "/clients") steps.abort();
        return answer;
      },
      probeDownload: s.provider.probeDownload,
    });
    const report = await runMorningProbeSteps(client, { ...RUN, signal: steps.signal, cleanupSignal: cleanup.signal });
    const by = Object.fromEntries(report.steps.map((step) => [step.key, step]));
    expect(by.invoice.outcome).toBe("aborted");
    expect(by.client_delete).toMatchObject({ outcome: "refused", status: 400 });
    expect(by.client_deactivate).toMatchObject({ outcome: "ok", status: 200 });
    expect(by.client_deactivate.fields[0]).toEqual(["זמן", "השלבים הקודמים נעצרו בזמן; הניקוי נוסה בזמן שנשאר"]);
    expect(s.calls.filter((c) => c.method === "DELETE" || c.method === "PUT")).toHaveLength(2);
  });

  it("L3: the PDF scan stops after 50 streams or 5 MB of inflated output", () => {
    const streams = (texts: string[]) =>
      new Uint8Array(
        Buffer.concat([
          Buffer.from("%PDF-1.4\n", "latin1"),
          ...texts.flatMap((text) => [Buffer.from("stream\n", "latin1"), deflateSync(Buffer.from(text, "latin1")), Buffer.from("\nendstream\n", "latin1")]),
        ]),
      );
    const many = Object.fromEntries(pdfFacts(streams([...Array.from({ length: 55 }, () => "other"), "Mexuz: late"])));
    expect(many['"Mexuz:" בטקסט הגולמי']).toMatch(/^לא נמצא/);
    expect(many["זרמים שנבדקו"]).toMatch(/^50 \(/);
    const big = Object.fromEntries(pdfFacts(streams(["a".repeat(6 * 1024 * 1024), "Mexuz: after"])));
    expect(big['"Mexuz:" בטקסט הגולמי']).toMatch(/^לא נמצא/);
    expect(big["זרמים שנבדקו"]).toMatch(/^1 \(/);
    const fine = Object.fromEntries(pdfFacts(streams(["other", "Mexuz: x"])));
    expect(fine['"Mexuz:" בטקסט הגולמי']).toBe("נמצא");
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

// TEMP-DOC06-PROBE (owner (500) א, 24 November 2026): the platform owner's one-off sandbox probe of Morning. Remove after
// DOC-06 sandbox checks are verified, together with src/app/admin/morning-probe/, probe-actions.ts, the probe part of
// src/features/invoicing/test-server.ts and probeRequest/probeDownload in providers/morning.ts.
//
// What it answers: whether Morning accepts a cheque payment row without bankAccount and with our bank code "12" (owner
// (502) ב), what a document and its client look like when read back (accountingKey, payment rows, remarks), and the PDF
// links, so the owner can see whether "Mexuz: <id>" and the bank value are printed (owner (477), (482)). Every step shows
// Morning's HTTP status and the relevant fields only: never the token, the key or a whole body.
// Added on 24 November 2026 (the owner read the sandbox PDFs: "Mexuz: <id>" is printed; bankName is printed as sent):
// (ז) a second receipt whose cheque row sends the bank's Hebrew name, and (ח) a third tax invoice sent with candidate
// document fields that might be kept but not printed (accountingKey, externalId, reference, internalRemarks), no remarks.

import "server-only";

import { inflateSync } from "node:zlib";

import type { ProviderFailure } from "../providers/types";
import { probeHostAllowed, type MorningInvoiceProvider, type ProbeAnswer } from "../providers/morning";
import { chequeBankValue } from "../providers/morning-api";
import { MORNING_SANDBOX_BASE, morningBase } from "../providers/morning-env";

import type { ProbeReport, ProbeStep, ProbeStepKey } from "./probe-texts";

export type { ProbeReport } from "./probe-texts";

type Env = Record<string, string | undefined>;

export const PROBE_CLIENT_NAME = "לקוח בדיקה Mexuz";
/** Our bank code sent on the cheque row (owner (482) א). */
export const PROBE_BANK_CODE = "12";
/** Sent only on the retry, when Morning refused the row without it. */
export const PROBE_BANK_ACCOUNT = "123456";
/** The owner, 24 November 2026: Morning prints bankName as sent ("בנק 12"); step (ז) sends the bank's Hebrew name instead. */
export const PROBE_BANK_NAME = chequeBankValue({ bank: PROBE_BANK_CODE, bankName: null }, "name") ?? "בנק הפועלים";

/**
 * Owner (477): document fields that might be kept but not printed. Step (ח) sends each with its own short marker and no
 * remarks, then reads the document back.
 */
export const PROBE_CANDIDATE_FIELDS = ["accountingKey", "externalId", "reference", "internalRemarks"] as const;
export function probeCandidateMarkers(ref: string): Record<(typeof PROBE_CANDIDATE_FIELDS)[number], string> {
  const tag = ref.replace(/[^0-9a-f]/gi, "").slice(0, 6).toUpperCase();
  return { accountingKey: `MXAK${tag}`, externalId: `MXEX${tag}`, reference: `MXRF${tag}`, internalRemarks: `MXIN${tag}` };
}

/** Where a marker appears in an answer, as dotted paths (at most 5, depth 6); never the values around it. */
export function markerPaths(json: unknown, marker: string, path = "", depth = 0, found: string[] = []): string[] {
  if (found.length >= 5 || depth > 6) return found;
  if (typeof json === "string") {
    if (json.includes(marker)) found.push(path || "(שורש)");
  } else if (Array.isArray(json)) {
    json.slice(0, 50).forEach((item, index) => markerPaths(item, marker, `${path}[${index}]`, depth + 1, found));
  } else if (isObject(json)) {
    for (const [key, value] of Object.entries(json).slice(0, 200)) markerPaths(value, marker, path ? `${path}.${key}` : key, depth + 1, found);
  }
  return found;
}

export type ProbeClient = Pick<MorningInvoiceProvider, "probeRequest" | "probeDownload">;

/**
 * The probe runs only against Morning's sandbox: MORNING_API_BASE must be SET and equal the sandbox base, and the resolved
 * environment must be the sandbox. Unset, production, another host = refused (no call at all).
 */
export function probeSandboxAllowed(env: Env = process.env): boolean {
  const given = (env.MORNING_API_BASE?.trim() ?? "").replace(/\/+$/, "");
  if (given !== MORNING_SANDBOX_BASE) return false;
  const base = morningBase(env);
  return base.ok && base.environment === "sandbox" && base.base === MORNING_SANDBOX_BASE;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const show = (value: unknown, max = 120): string => {
  if (value === undefined) return "(אין שדה)";
  if (value === null) return "null";
  const text = typeof value === "string" ? value : typeof value === "number" || typeof value === "boolean" ? String(value) : JSON.stringify(value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
};
const idOf = (json: unknown): string | null => {
  if (!isObject(json)) return null;
  const id = json.id;
  return typeof id === "string" && /^[A-Za-z0-9-]{1,64}$/.test(id) ? id : null;
};

/** Morning's own error fields only (errorCode, errorMessage cut short); never the rest of a refusal's body. */
function errorFields(json: unknown): [string, string][] {
  if (!isObject(json)) return [];
  const fields: [string, string][] = [];
  if (json.errorCode !== undefined) fields.push(["errorCode", show(json.errorCode)]);
  if (json.errorMessage !== undefined) fields.push(["errorMessage", show(json.errorMessage, 200)]);
  return fields;
}

const failed = (key: ProbeStepKey, answer: ProviderFailure): ProbeStep => ({
  key,
  outcome: answer.code === "aborted" ? "aborted" : "failed",
  status: null,
  fields: [["קוד", answer.code]],
});
const skipped = (key: ProbeStepKey, why: string): ProbeStep => ({ key, outcome: "skipped", status: null, fields: [["סיבה", why]] });
const answered = (key: ProbeStepKey, answer: ProbeAnswer, fields: [string, string][]): ProbeStep => {
  const ok = answer.status >= 200 && answer.status < 300;
  return { key, outcome: ok ? "ok" : "refused", status: answer.status, fields: ok ? fields : errorFields(answer.json) };
};

/** A document read back: the fields the owner's questions need, nothing else of the client. */
function documentFields(json: unknown): [string, string][] {
  if (!isObject(json)) return [["תשובה", "לא JSON"]];
  const fields: [string, string][] = [
    ["type", show(json.type)],
    ["number", show(json.number)],
    ["amount", show(json.amount)],
    ["vat", show(json.vat)],
    ["vatType", show(json.vatType)],
    ["remarks", show(json.remarks)],
    ["description", show(json.description)],
  ];
  const client = isObject(json.client) ? json.client : null;
  if (client) {
    fields.push(["client.id", show(client.id)]);
    fields.push(["client.name", show(client.name)]);
    fields.push(["client.accountingKey חזר?", client.accountingKey === undefined ? "לא" : `כן: ${show(client.accountingKey)}`]);
    fields.push(["שדות הלקוח שחזרו", Object.keys(client).sort().join(", ")]);
  } else {
    fields.push(["client", "(אין)"]);
  }
  const payments = Array.isArray(json.payment) ? json.payment : [];
  payments.slice(0, 5).forEach((row, index) => {
    if (!isObject(row)) return;
    const n = index + 1;
    fields.push([`payment[${n}].type`, show(row.type)]);
    fields.push([`payment[${n}].name`, show(row.name)]);
    fields.push([`payment[${n}].bankName`, show(row.bankName)]);
    fields.push([`payment[${n}].bankBranch`, show(row.bankBranch)]);
    fields.push([`payment[${n}].bankAccount`, show(row.bankAccount)]);
    fields.push([`payment[${n}].chequeNum`, show(row.chequeNum)]);
    fields.push([`payment[${n}].price`, show(row.price)]);
  });
  if (payments.length === 0) fields.push(["payment", "(אין שורות תשלום)"]);
  return fields;
}

/**
 * What can be told of a PDF without a PDF reader (none is in the project): its size, that it is a PDF, how many pages, and
 * whether an ASCII "Mexuz:" appears in its decompressed streams. A Hebrew PDF usually stores text as glyph numbers, so "not
 * found" proves nothing: the owner opens the link and looks.
 */
export function pdfFacts(bytes: Uint8Array): [string, string][] {
  const buffer = Buffer.from(bytes);
  const head = buffer.subarray(0, 5).toString("latin1");
  const raw = buffer.toString("latin1");
  const pages = (raw.match(/\/Type\s*\/Page(?![s\w])/g) ?? []).length;
  let found = raw.includes("Mexuz:");
  let streams = 0;
  let inflated = 0;
  let stopped = false;
  if (!found) {
    const marker = /stream\r?\n/g;
    let match: RegExpExecArray | null;
    // review L3: at most PDF_SCAN_STREAMS streams and PDF_SCAN_BYTES of inflated output in all, then stop
    while ((match = marker.exec(raw)) !== null) {
      if (streams >= PDF_SCAN_STREAMS || inflated >= PDF_SCAN_BYTES) {
        stopped = true;
        break;
      }
      const start = match.index + match[0].length;
      const end = raw.indexOf("endstream", start);
      if (end < 0) break;
      streams += 1;
      try {
        const out = inflateSync(buffer.subarray(start, end), { maxOutputLength: PDF_SCAN_BYTES - inflated });
        inflated += out.byteLength;
        if (out.toString("latin1").includes("Mexuz:")) {
          found = true;
          break;
        }
      } catch (error) {
        // the budget ran out inside this stream: stop; any other error = not a deflated stream (an image, another filter)
        if ((error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") {
          stopped = true;
          break;
        }
      }
      marker.lastIndex = end + "endstream".length;
    }
  }
  return [
    ["גודל", `${bytes.byteLength.toLocaleString("en-US")} בתים`],
    ["PDF תקין בתחילתו", head === "%PDF-" ? "כן" : "לא"],
    ["עמודים (ספירה גסה)", String(pages)],
    ['"Mexuz:" בטקסט הגולמי', found ? "נמצא" : "לא נמצא (לא מוכיח: עברית נשמרת לרוב כמספרי גליפים; פתחו את הקישור ובדקו בעין)"],
    ["זרמים שנבדקו", `${streams}${stopped ? " (הבדיקה נעצרה במגבלה: 50 זרמים או 5MB)" : ""}`],
    ["חילוץ טקסט מלא", "לא זמין (אין קורא PDF בפרויקט)"],
  ];
}

/**
 * Morning's answer to deleting a client that has documents (sandbox, 24 November 2026: 400 errorCode 2203 "לא ניתן למחוק לקוח
 * שהופקו עבורו מסמכים"; 1016 likely the same). Not an error: the client is deactivated instead.
 */
export const CLIENT_HAS_DOCUMENTS_CODES = [2203, 1016] as const;
export const CLIENT_KEPT_TEXT = "הושבת (לא ניתן למחוק לקוח עם מסמכים)";

export function clientHasDocuments(answer: Pick<ProbeAnswer, "status" | "json">): boolean {
  if (answer.status !== 400 || !isObject(answer.json)) return false;
  const raw = answer.json.errorCode;
  const code = typeof raw === "number" ? raw : typeof raw === "string" && /^\d{1,6}$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
  return (CLIENT_HAS_DOCUMENTS_CODES as readonly number[]).includes(code);
}

const PDF_SCAN_STREAMS = 50;
const PDF_SCAN_BYTES = 5 * 1024 * 1024;

type RunOptions = {
  /** Today in Israel, YYYY-MM-DD */
  today: string;
  /** Stops steps (a) to (e); nothing more of them is sent once it fired */
  signal?: AbortSignal;
  /**
   * Review L1: stops step (f), the test client's clean-up, which is still tried after `signal` fired, with the time left
   * until this one fires. Absent = `signal`.
   */
  cleanupSignal?: AbortSignal;
  /** Our request ids written in remarks (fresh per run) */
  invoiceRef: string;
  receiptRef: string;
  /** Step (ז)'s request id in remarks, and step (ח)'s markers' tag (fresh per run); absent = derived from the two above */
  receiptNameRef?: string;
  fieldsRef?: string;
};

const LINE_TEXT = "בדיקת חיבור Mexuz";

/** The probe's steps in order; each one's outcome is kept, and a failure only skips the steps that need its result. */
export async function runMorningProbeSteps(client: ProbeClient, options: RunOptions): Promise<ProbeReport> {
  const steps: ProbeStep[] = [];
  const documentIds: string[] = [];
  const pdfLinks: { label: string; url: string }[] = [];
  const signal = options.signal;
  const call = (method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown) => client.probeRequest(method, path, body, { signal });
  const safe = async <T,>(run: () => Promise<T>): Promise<T | ProviderFailure> => {
    try {
      return await run();
    } catch {
      return { ok: false, kind: "retry", code: signal?.aborted ? "aborted" : "unreachable" };
    }
  };

  // (a) the test client
  let clientId: string | null = null;
  const made = await safe(() => call("POST", "/clients", { name: PROBE_CLIENT_NAME, active: true, send: false, emails: [], accountingKey: "mexuz-probe" }));
  if (!made.ok) steps.push(failed("client_create", made));
  else {
    clientId = idOf(made.json);
    const json = isObject(made.json) ? made.json : {};
    steps.push(answered("client_create", made, [["id", show(clientId)], ["accountingKey", show(json.accountingKey)], ["active", show(json.active)]]));
  }

  // (b) a tax invoice of 1 ILS before VAT
  let invoiceId: string | null = null;
  if (!clientId) steps.push(skipped("invoice", "אין לקוח בדיקה"));
  else {
    const issued = await safe(() =>
      call("POST", "/documents", {
        type: 305,
        date: options.today,
        lang: "he",
        currency: "ILS",
        vatType: 0,
        remarks: `Mexuz: ${options.invoiceRef}`,
        attachment: false,
        client: { id: clientId, name: PROBE_CLIENT_NAME, emails: [] },
        income: [{ description: LINE_TEXT, quantity: 1, price: 1, currency: "ILS", vatType: 0 }],
      }),
    );
    if (!issued.ok) steps.push(failed("invoice", issued));
    else {
      invoiceId = idOf(issued.json);
      const json = isObject(issued.json) ? issued.json : {};
      steps.push(answered("invoice", issued, [["id", show(invoiceId)], ["number", show(json.number)], ["vatRate", show(json.vatRate)]]));
      if (invoiceId) documentIds.push(invoiceId);
    }
  }

  // (d) the invoice read back (its amount is the receipt's)
  let amount = 1.18;
  if (!invoiceId) steps.push(skipped("invoice_read", "החשבונית לא הופקה"));
  else {
    const read = await safe(() => call("GET", `/documents/${invoiceId}`));
    if (!read.ok) steps.push(failed("invoice_read", read));
    else {
      steps.push(answered("invoice_read", read, documentFields(read.json)));
      if (isObject(read.json) && typeof read.json.amount === "number" && read.json.amount > 0) amount = read.json.amount;
    }
  }

  // (c) a receipt for it, paid by a cheque WITHOUT bankAccount and with our bank code; one retry with an account number
  let receiptId: string | null = null;
  if (!invoiceId || !clientId) steps.push(skipped("receipt", "החשבונית לא הופקה"));
  else {
    const receiptBody = (withAccount: boolean) => ({
      type: 400,
      date: options.today,
      lang: "he",
      currency: "ILS",
      vatType: 0,
      remarks: `Mexuz: ${options.receiptRef}`,
      attachment: false,
      client: { id: clientId, name: PROBE_CLIENT_NAME, emails: [] },
      // the same row as the invoice, as our adapter sends a receipt's lines (morning-api.ts documentBody)
      income: [{ description: LINE_TEXT, quantity: 1, price: 1, currency: "ILS", vatType: 0 }],
      payment: [
        {
          type: 2,
          date: options.today,
          price: amount,
          currency: "ILS",
          chequeNum: "1001",
          bankName: PROBE_BANK_CODE,
          bankBranch: "001",
          ...(withAccount ? { bankAccount: PROBE_BANK_ACCOUNT } : {}),
        },
      ],
      linkedDocumentIds: [invoiceId],
      linkType: "link",
    });
    const first = await safe(() => call("POST", "/documents", receiptBody(false)));
    if (!first.ok) {
      steps.push(failed("receipt", first));
      steps.push(skipped("receipt_retry", "הניסיון הראשון לא קיבל תשובה"));
    } else {
      const firstOk = first.status >= 200 && first.status < 300;
      steps.push(answered("receipt", first, [["id", show(idOf(first.json))], ["number", show(isObject(first.json) ? first.json.number : undefined)], ["Morning קיבל צ'ק בלי מספר חשבון", firstOk ? "כן" : "לא"]]));
      if (firstOk) {
        receiptId = idOf(first.json);
        steps.push(skipped("receipt_retry", "לא נדרש: הניסיון הראשון התקבל"));
      } else {
        const second = await safe(() => call("POST", "/documents", receiptBody(true)));
        if (!second.ok) steps.push(failed("receipt_retry", second));
        else {
          steps.push(answered("receipt_retry", second, [["id", show(idOf(second.json))], ["number", show(isObject(second.json) ? second.json.number : undefined)]]));
          if (second.status >= 200 && second.status < 300) receiptId = idOf(second.json);
        }
      }
    }
    if (receiptId) documentIds.push(receiptId);
  }

  // (d) the receipt read back: what bankName came back as
  if (!receiptId) steps.push(skipped("receipt_read", "הקבלה לא הופקה"));
  else {
    const read = await safe(() => call("GET", `/documents/${receiptId}`));
    steps.push(read.ok ? answered("receipt_read", read, documentFields(read.json)) : failed("receipt_read", read));
  }

  // (e) each document's Hebrew PDF, downloaded on our server
  async function pdfStep(key: "invoice_pdf" | "receipt_pdf" | "invoice_fields_pdf", id: string, label: string): Promise<void> {
    const links = await safe(() => call("GET", `/documents/${id}/download/links`));
    if (!links.ok) {
      steps.push(failed(key, links));
      return;
    }
    if (links.status < 200 || links.status >= 300 || !isObject(links.json)) {
      steps.push(answered(key, links, []));
      return;
    }
    const he = typeof links.json.he === "string" && links.json.he.startsWith("https://") ? links.json.he : null;
    const fields: [string, string][] = [
      ["קישור he", he ? "יש" : "אין"],
      ["קישור en", typeof links.json.en === "string" ? "יש" : "אין"],
      ["קישור origin", typeof links.json.origin === "string" ? "יש" : "אין"],
    ];
    if (!he) {
      steps.push({ key, outcome: "refused", status: links.status, fields });
      return;
    }
    let host: string | null = null;
    try {
      host = new URL(he).hostname;
    } catch {
      host = null;
    }
    // review M1: a link on a host that is not Morning's is neither downloaded nor shown (the hostname only is reported)
    if (host === null || !probeHostAllowed(host)) {
      steps.push({ key, outcome: "refused", status: links.status, fields: [...fields, ["הורדה", `host not allowed: ${host ?? "?"}`]] });
      return;
    }
    pdfLinks.push({ label, url: he });
    const pdf = await safe(() => client.probeDownload(he, { signal }));
    if ("kind" in pdf) {
      steps.push({ key, outcome: pdf.code === "aborted" ? "aborted" : "failed", status: links.status, fields: [...fields, ["הורדה", pdf.code]] });
      return;
    }
    const downloaded = pdf;
    if (!downloaded.bytes) {
      const why = downloaded.note ?? (downloaded.status === null ? "בלי תשובה" : `HTTP ${downloaded.status}, בלי תוכן`);
      steps.push({ key, outcome: "failed", status: downloaded.status, fields: [...fields, ["הורדה", why]] });
      return;
    }
    steps.push({ key, outcome: "ok", status: downloaded.status, fields: [...fields, ...pdfFacts(downloaded.bytes)] });
  }
  for (const [key, id, label] of [["invoice_pdf", invoiceId, "חשבונית"], ["receipt_pdf", receiptId, "קבלה"]] as const) {
    if (!id) steps.push(skipped(key, "המסמך לא הופק"));
    else await pdfStep(key, id, label);
  }

  // (ז) a second receipt: the cheque row with the bank's Hebrew name and an account number; what bankName came back as
  let receiptNameId: string | null = null;
  if (!clientId) steps.push(skipped("receipt_name", "אין לקוח בדיקה"), skipped("receipt_name_read", "אין לקוח בדיקה"));
  else {
    const sent = await safe(() =>
      call("POST", "/documents", {
        type: 400,
        date: options.today,
        lang: "he",
        currency: "ILS",
        vatType: 0,
        remarks: `Mexuz: ${options.receiptNameRef ?? options.receiptRef}`,
        attachment: false,
        client: { id: clientId, name: PROBE_CLIENT_NAME, emails: [] },
        income: [{ description: LINE_TEXT, quantity: 1, price: 1, currency: "ILS", vatType: 0 }],
        payment: [
          {
            type: 2,
            date: options.today,
            price: amount,
            currency: "ILS",
            chequeNum: "1002",
            bankName: PROBE_BANK_NAME,
            bankBranch: "001",
            bankAccount: PROBE_BANK_ACCOUNT,
          },
        ],
      }),
    );
    if (!sent.ok) steps.push(failed("receipt_name", sent));
    else {
      const ok = sent.status >= 200 && sent.status < 300;
      if (ok) receiptNameId = idOf(sent.json);
      steps.push(
        answered("receipt_name", sent, [
          ["id", show(receiptNameId)],
          ["number", show(isObject(sent.json) ? sent.json.number : undefined)],
          ["bankName שנשלח", PROBE_BANK_NAME],
          ["Morning קיבל שם בנק בעברית", "כן"],
        ]),
      );
    }
    if (receiptNameId) documentIds.push(receiptNameId);
    if (!receiptNameId) steps.push(skipped("receipt_name_read", "הקבלה השנייה לא הופקה"));
    else {
      const read = await safe(() => call("GET", `/documents/${receiptNameId}`));
      steps.push(read.ok ? answered("receipt_name_read", read, documentFields(read.json)) : failed("receipt_name_read", read));
    }
  }

  // (ח) a third tax invoice of 1 ILS with candidate unprinted fields and NO remarks; which of them Morning kept
  let fieldsId: string | null = null;
  const markers = probeCandidateMarkers(options.fieldsRef ?? options.invoiceRef);
  if (!clientId) steps.push(skipped("invoice_fields", "אין לקוח בדיקה"), skipped("invoice_fields_read", "אין לקוח בדיקה"));
  else {
    const sent = await safe(() =>
      call("POST", "/documents", {
        type: 305,
        date: options.today,
        lang: "he",
        currency: "ILS",
        vatType: 0,
        attachment: false,
        ...markers,
        client: { id: clientId, name: PROBE_CLIENT_NAME, emails: [] },
        income: [{ description: LINE_TEXT, quantity: 1, price: 1, currency: "ILS", vatType: 0 }],
      }),
    );
    if (!sent.ok) steps.push(failed("invoice_fields", sent));
    else {
      const ok = sent.status >= 200 && sent.status < 300;
      if (ok) fieldsId = idOf(sent.json);
      steps.push(
        answered("invoice_fields", sent, [
          ["id", show(fieldsId)],
          ["number", show(isObject(sent.json) ? sent.json.number : undefined)],
          ...PROBE_CANDIDATE_FIELDS.map((field): [string, string] => [`נשלח ${field}`, markers[field]]),
        ]),
      );
    }
    if (fieldsId) documentIds.push(fieldsId);
    if (!fieldsId) steps.push(skipped("invoice_fields_read", "החשבונית השלישית לא הופקה"));
    else {
      const read = await safe(() => call("GET", `/documents/${fieldsId}`));
      if (!read.ok) steps.push(failed("invoice_fields_read", read));
      else {
        const json = isObject(read.json) ? read.json : {};
        const fields: [string, string][] = PROBE_CANDIDATE_FIELDS.flatMap((field): [string, string][] => {
          const value = json[field];
          const kept = value === markers[field] ? "נשמר (אותו ערך)" : value === undefined ? "לא חזר" : `חזר בערך אחר: ${show(value)}`;
          const where = markerPaths(read.json, markers[field]);
          return [
            [field, kept],
            [`${field}: איפה הסימון בתשובה`, where.length > 0 ? where.join(", ") : "לא נמצא"],
          ];
        });
        fields.push(["remarks", show(json.remarks)]);
        steps.push(answered("invoice_fields_read", read, fields));
      }
    }
  }
  // its Hebrew PDF, so the owner checks by eye whether a kept field is printed
  if (!fieldsId) steps.push(skipped("invoice_fields_pdf", "החשבונית השלישית לא הופקה"));
  else await pdfStep("invoice_fields_pdf", fieldsId, "חשבונית שלישית");

  // (f) the test client: delete; Morning deletes only an inactive client with no documents, so then deactivate
  // review L1: tried even when the earlier steps ran out of time, with the time left for the clean-up
  const cleanupSignal = options.cleanupSignal ?? signal;
  const late: [string, string][] = signal?.aborted ? [["זמן", "השלבים הקודמים נעצרו בזמן; הניקוי נוסה בזמן שנשאר"]] : [];
  const cleanup = (method: "PUT" | "DELETE", path: string, body?: unknown) => client.probeRequest(method, path, body, { signal: cleanupSignal });
  const safeCleanup = async (run: () => ReturnType<typeof cleanup>) => {
    try {
      return await run();
    } catch {
      return { ok: false, kind: "retry", code: cleanupSignal?.aborted ? "aborted" : "unreachable" } as ProviderFailure;
    }
  };
  const withLate = (step: ProbeStep): ProbeStep => ({ ...step, fields: [...late, ...step.fields] });
  if (!clientId) steps.push(skipped("client_delete", "אין לקוח בדיקה"), skipped("client_deactivate", "אין לקוח בדיקה"));
  else {
    const removed = await safeCleanup(() => cleanup("DELETE", `/clients/${clientId}`));
    const removedOk = removed.ok && removed.status >= 200 && removed.status < 300;
    // a client with documents is never deleted by Morning: not an error, it is deactivated below
    if (removed.ok && clientHasDocuments(removed)) {
      steps.push(withLate({ key: "client_delete", outcome: "skipped", status: removed.status, fields: [["תוצאה", CLIENT_KEPT_TEXT], ...errorFields(removed.json)] }));
    } else {
      steps.push(withLate(removed.ok ? answered("client_delete", removed, []) : failed("client_delete", removed)));
    }
    if (removedOk) steps.push(skipped("client_deactivate", "לא נדרש: הלקוח נמחק"));
    else {
      const off = await safeCleanup(() => cleanup("PUT", `/clients/${clientId}`, { name: PROBE_CLIENT_NAME, active: false }));
      steps.push(
        withLate(off.ok ? answered("client_deactivate", off, [["active", show(isObject(off.json) ? off.json.active : undefined)]]) : failed("client_deactivate", off)),
      );
    }
  }

  return { steps, clientId, documentIds, pdfLinks };
}

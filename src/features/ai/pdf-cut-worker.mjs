// BIZ-06 completion, review of d85f1292: the ONLY place the server parses a PDF a person sent. It runs inside a
// worker_threads Worker started by ./pdf-first-page-server.ts with a memory cap and a hard time limit, so a hostile file
// (a page tree that is a DAG, a decompression bomb, a deep structure) can only end this thread, never the server.
// In: workerData = the PDF bytes (Uint8Array). Out: one message, {ok: true, bytes, pages} or {ok: false}.
import { parentPort, workerData } from "node:worker_threads";
import { PDFDocument } from "pdf-lib";

async function cut(input) {
  try {
    const source = await PDFDocument.load(input, { updateMetadata: false });
    const pages = source.getPageCount();
    if (pages < 1) return { ok: false };
    const out = await PDFDocument.create({ updateMetadata: false });
    const [page] = await out.copyPages(source, [0]);
    out.addPage(page);
    // no object streams, a classic xref table: what the pre-scan lets through
    const bytes = await out.save({ useObjectStreams: false });
    return { ok: true, bytes, pages };
  } catch {
    return { ok: false };
  }
}

const result = await cut(workerData);
parentPort.postMessage(result, result.ok ? [result.bytes.buffer] : []);

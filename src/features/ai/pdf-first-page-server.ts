// BIZ-06 completion, review of d85f1292: the server's first-page cut runs ONLY in an isolated worker thread. Pattern
// matching cannot make a hostile PDF safe to parse (a page tree that is a DAG, a decompression bomb), so pdf-lib runs in
// ./pdf-cut-worker.mjs under resourceLimits (128 MB old space, 32 MB young, 4 MB stack) and a hard wall clock; past it the
// worker is terminated; the main thread also reads its heap every 25 ms and ends it past 160 MB (a process-wide
// --max-old-space-size overrides resourceLimits). Any timeout, error, exit or out-of-memory refuses the file ("צלמו את העמוד"); a file pdf-lib
// answers as unreadable (encrypted, no page) is "unreadable". One worker at a time per instance; a few requests wait in
// turn, more are answered "busy". The cheap pre-scan (pdfRefusedUnread) runs first, outside the worker.
import "server-only";

import { Worker } from "node:worker_threads";

import { isPdfBytes, pdfRefusedUnread } from "./pdf-limits";

export const PDF_WORKER_TIMEOUT_MS = 2000;
export const PDF_WORKER_LIMITS = { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 } as const;
/**
 * resourceLimits alone is not enough: a process-wide V8 flag (NODE_OPTIONS=--max-old-space-size, seen in this
 * environment, possibly on the host) overrides a worker's heap limit. So the main thread also reads the worker's heap
 * every PDF_WORKER_POLL_MS and terminates it past PDF_WORKER_HEAP_MAX_BYTES (used heap plus external memory).
 */
export const PDF_WORKER_HEAP_MAX_BYTES = 160 * 1024 * 1024;
const PDF_WORKER_POLL_MS = 25;
const MAX_WAITING = 4;

export type ServerFirstPage =
  | { ok: true; bytes: Uint8Array; pages: number }
  | { ok: false; reason: "refused" | "unreadable" | "busy" };

/**
 * Review of 7ece6b2e: at most PDF_CUTS_PER_PERSON cuts per person and business in PDF_CUTS_WINDOW_MS, counted in this
 * instance's memory (no database round trip; a person spread over many instances gets that many times the allowance,
 * accepted: the worker bounds each cut anyway). Taken before the queue, so one member cannot hold it.
 */
export const PDF_CUTS_PER_PERSON = 10;
export const PDF_CUTS_WINDOW_MS = 10 * 60 * 1000;
const PDF_CUT_KEYS_MAX = 10_000;
const cutTimes = new Map<string, number[]>();

/** Takes one PDF cut for this person in this business; false when the allowance of the window is used up. */
export function takePdfCutTurn(orgId: string, userId: string, now: number = Date.now()): boolean {
  const key = `${orgId}:${userId}`;
  const recent = (cutTimes.get(key) ?? []).filter((at) => now - at < PDF_CUTS_WINDOW_MS);
  if (recent.length >= PDF_CUTS_PER_PERSON) {
    cutTimes.set(key, recent);
    return false;
  }
  recent.push(now);
  cutTimes.delete(key); // re-inserted last: the map's order is the least recently used first
  cutTimes.set(key, recent);
  if (cutTimes.size > PDF_CUT_KEYS_MAX) {
    const oldest = cutTimes.keys().next().value;
    if (oldest !== undefined) cutTimes.delete(oldest);
  }
  return true;
}

/** Tests only: forgets every count. */
export function resetPdfCutTurns(): void {
  cutTimes.clear();
}

let chain: Promise<unknown> = Promise.resolve();
let waiting = 0;

function runWorker(bytes: Uint8Array, timeoutMs: number): Promise<ServerFirstPage> {
  return new Promise((resolve) => {
    let settled = false;
    let worker: Worker | undefined;
    const finish = (answer: ServerFirstPage) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (poll) clearInterval(poll);
      void worker?.terminate().catch(() => undefined);
      resolve(answer);
    };
    let poll: ReturnType<typeof setInterval> | undefined;
    const timer = setTimeout(() => finish({ ok: false, reason: "refused" }), timeoutMs);
    try {
      worker = new Worker(new URL("./pdf-cut-worker.mjs", import.meta.url), {
        workerData: bytes,
        resourceLimits: PDF_WORKER_LIMITS,
        stdout: true,
        stderr: true,
      });
    } catch {
      finish({ ok: false, reason: "refused" });
      return;
    }
    const running = worker;
    running.once("online", () => {
      if (settled || typeof running.getHeapStatistics !== "function") return;
      poll = setInterval(() => {
        running
          .getHeapStatistics()
          .then((heap) => {
            if (heap.used_heap_size + heap.external_memory > PDF_WORKER_HEAP_MAX_BYTES) finish({ ok: false, reason: "refused" });
          })
          .catch(() => undefined);
      }, PDF_WORKER_POLL_MS);
    });
    worker.once("message", (message: unknown) => {
      const m = message as { ok?: unknown; bytes?: unknown; pages?: unknown } | null;
      if (m && m.ok === true && m.bytes instanceof Uint8Array && typeof m.pages === "number") {
        finish({ ok: true, bytes: m.bytes, pages: m.pages });
      } else {
        finish({ ok: false, reason: "unreadable" });
      }
    });
    worker.once("error", () => finish({ ok: false, reason: "refused" }));
    worker.once("exit", () => finish({ ok: false, reason: "refused" }));
  });
}

/**
 * The worker alone, without the pre-scan and the turn: one isolated cut. Exported for the tests that prove the worker's
 * own bounds (a hostile file the pre-scan would have stopped); the action calls serverFirstPagePdf.
 */
export function firstPageInWorker(bytes: Uint8Array, timeoutMs: number = PDF_WORKER_TIMEOUT_MS): Promise<ServerFirstPage> {
  return runWorker(bytes, timeoutMs);
}

/** The first page of a PDF as a new one-page PDF, cut in the isolated worker (see the header). */
export async function serverFirstPagePdf(
  bytes: Uint8Array,
  timeoutMs: number = PDF_WORKER_TIMEOUT_MS,
): Promise<ServerFirstPage> {
  if (!isPdfBytes(bytes)) return { ok: false, reason: "unreadable" };
  if (pdfRefusedUnread(bytes)) return { ok: false, reason: "refused" };
  if (waiting >= MAX_WAITING) return { ok: false, reason: "busy" };
  waiting += 1;
  const turn = chain.then(() => runWorker(bytes, timeoutMs));
  chain = turn.catch(() => undefined);
  try {
    return await turn;
  } finally {
    waiting -= 1;
  }
}

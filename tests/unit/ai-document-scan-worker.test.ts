import { readFileSync } from "node:fs";
import { join } from "node:path";

import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";

import { firstPagePdf } from "@/features/ai/pdf-first-page";
import { PDF_WORKER_HEAP_MAX_BYTES, PDF_WORKER_LIMITS, PDF_WORKER_TIMEOUT_MS, firstPageInWorker, serverFirstPagePdf } from "@/features/ai/pdf-first-page-server";
import { pdfRefusedUnread } from "@/features/ai/pdf-limits";

// Review of d85f1292: the server parses a person's PDF only inside an isolated worker (memory cap, hard time limit), after
// a linear pre-scan. Every hostile file of the review is refused within about 2.5 s; the browser's real cut passes.

const root = join(__dirname, "..", "..");
const enc = (text: string) => new TextEncoder().encode(text);

async function makePdf(pages: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i += 1) doc.addPage([200, 200]).drawText(`page ${i + 1}`, { x: 20, y: 100, size: 12 });
  return doc.save({ useObjectStreams: false });
}

/** A classic-xref PDF whose page tree is a DAG: `depth` Pages nodes, each listing the next one `width` times. */
function dagPdf(width: number, depth: number, kidRef: (kid: number, k: number) => string = (kid) => `${kid} 0 R`): Uint8Array {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>"];
  for (let d = 0; d < depth; d += 1) {
    const kid = 3 + d;
    objects.push(`<< /Type /Pages /Count 1 /Kids [${Array.from({ length: width }, (_, k) => kidRef(kid, k)).join(" ")}] >>`);
  }
  objects.push(`<< /Type /Page /Parent ${1 + depth} 0 R /MediaBox [0 0 10 10] >>`);
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return enc(out);
}

async function timed<T>(work: () => Promise<T> | T): Promise<{ value: T; ms: number }> {
  const start = performance.now();
  const value = await work();
  return { value, ms: performance.now() - start };
}

describe("the pre-scan is a linear tokenizer", () => {
  it("a 950 KB run of digits (and of 'n g' pairs) is scanned in well under a second", async () => {
    const digits = enc(`%PDF-1.4\n${"1".repeat(950_000)}`);
    const pairs = enc(`%PDF-1.4\n${"1 0 ".repeat(237_000)}`);
    for (const file of [digits, pairs]) {
      const { value, ms } = await timed(() => pdfRefusedUnread(file));
      expect(value).toBe(false);
      expect(ms).toBeLessThan(1000);
    }
  });

  it("NUL, tab, form feed and comments are PDF whitespace: /XRef, /ObjStm and a /Filter array behind them are refused", () => {
    const files = [
      "%PDF-1.5\n7 0 obj << /Type /XRef\0/Size 8 >> endobj",
      "%PDF-1.5\n7 0 obj << /Type /ObjStm\0/N 1 >> endobj",
      "%PDF-1.5\n7 0 obj << /Filter\0[/FlateDecode /FlateDecode] >> endobj",
      "%PDF-1.5\n7 0 obj << /Type\f/XRef\t>> endobj",
      `%PDF-1.5\n7 0 obj << /Filter${" ".repeat(200)}\n% a comment\n%another\n[/FlateDecode] >> endobj`,
      "%PDF-1.5\n7 0 obj << /Filter 9 0 R /Length 3 >> endobj",
      "%PDF-1.5\n7 0 obj << /Type /X#52#65f >> endobj",
    ];
    for (const file of files) expect(pdfRefusedUnread(enc(file))).toBe(true);
    // a comment never hides what follows it on the next line, and a comment's own text is not read
    expect(pdfRefusedUnread(enc("%PDF-1.5\n% /XRef in a comment\n1 0 obj << /Type /Catalog >> endobj"))).toBe(false);
  });

  it("an object named twice in /Kids anywhere (a page DAG) is refused, also written as 03", () => {
    expect(pdfRefusedUnread(dagPdf(300, 3))).toBe(true);
    expect(pdfRefusedUnread(dagPdf(2, 1, (kid, k) => (k === 0 ? `${kid} 0 R` : `0${kid} 0 R`)))).toBe(true);
    const across = enc("%PDF-1.4\n2 0 obj << /Kids [3 0 R 4 0 R] >> endobj\n3 0 obj << /Kids [5 0 R] >> endobj\n4 0 obj << /Kids [5 0 R] >> endobj");
    expect(pdfRefusedUnread(across)).toBe(true);
  });

  it("the browser's real cut passes, also of a one-page tree", async () => {
    for (const pages of [1, 3, 12]) {
      const cut = await firstPagePdf(await makePdf(pages));
      expect(pdfRefusedUnread(cut!.bytes)).toBe(false);
    }
  });
});

describe("the isolated worker", () => {
  it("runs pdf-lib in a worker thread with a memory cap and a 2 s limit; the module never imports pdf-lib itself", () => {
    expect(PDF_WORKER_LIMITS).toEqual({ maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 });
    expect(PDF_WORKER_TIMEOUT_MS).toBe(2000);
    expect(PDF_WORKER_HEAP_MAX_BYTES).toBe(160 * 1024 * 1024);
    const server = readFileSync(join(root, "src/features/ai/pdf-first-page-server.ts"), "utf8");
    expect(server).toContain('new Worker(new URL("./pdf-cut-worker.mjs", import.meta.url)');
    expect(server).not.toMatch(/from "pdf-lib"/);
    const actions = readFileSync(join(root, "src/features/ai/card-scan-actions.ts"), "utf8");
    expect(actions).not.toMatch(/pdf-lib|firstPagePdf\(/);
    expect(actions).toContain("serverFirstPagePdf(bytes)");
  });

  it("cuts a real several-page PDF to one page in the worker", async () => {
    const four = await makePdf(4);
    const { value, ms } = await timed(() => serverFirstPagePdf(four));
    expect(value.ok).toBe(true);
    if (value.ok) {
      expect(value.pages).toBe(4);
      expect((await PDFDocument.load(value.bytes)).getPageCount()).toBe(1);
    }
    expect(ms).toBeLessThan(2500);
  });

  it.each([
    ["DAG ×300, 3 levels (27M pages)", 300],
    ["DAG ×1000, 3 levels (1G pages)", 1000],
  ])("%s, past the pre-scan, is ended within 2.5 s with bounded memory", async (_label, width) => {
    // each kid written with a different number of leading zeros, so the pre-scan's own rule is not what stops it here
    const file = dagPdf(width, 3, (kid, k) => `${"0".repeat(k)}${kid} 0 R`);
    const rssBefore = process.memoryUsage().rss;
    let peak = rssBefore;
    const sample = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 10);
    const { value, ms } = await timed(() => firstPageInWorker(file));
    clearInterval(sample);
    expect(value).toEqual({ ok: false, reason: "refused" });
    expect(ms).toBeLessThan(2500);
    // the heap watchdog ends the worker near 160 MB of heap; the process's resident size grows by a bounded amount
    expect(peak - rssBefore).toBeLessThan(400 * 1024 * 1024);
    console.info(`${_label}: refused in ${Math.round(ms)} ms, peak rss +${Math.round((peak - rssBefore) / 1e6)} MB`);
  }, 10_000);

  it("a page-tree cycle and a broken file end as unreadable or refused, never a hang", async () => {
    const cycle = enc(
      "%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [2 0 R 3 0 R] /Count 2 >> endobj\n" +
        "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF",
    );
    for (const file of [cycle, enc("%PDF-1.7 broken")]) {
      const { value, ms } = await timed(() => serverFirstPagePdf(file));
      expect(value.ok).toBe(false);
      expect(ms).toBeLessThan(2500);
    }
  });

  it("every hostile file of the review is refused by serverFirstPagePdf within 2.5 s", async () => {
    const files = [
      enc(`%PDF-1.4\n${"1".repeat(900_000)}`),
      enc("%PDF-1.5\n7 0 obj << /Type /XRef\0/Size 8 >> endobj"),
      enc("%PDF-1.5\n7 0 obj << /Type /ObjStm\0/N 1 >> endobj"),
      enc("%PDF-1.5\n7 0 obj << /Filter\0[/FlateDecode /FlateDecode] >> endobj"),
      enc(`%PDF-1.5\n7 0 obj << /Filter${" ".repeat(200)}[/FlateDecode] >> endobj`),
      dagPdf(300, 3),
      dagPdf(1000, 3),
    ];
    for (const [index, file] of files.entries()) {
      const { value, ms } = await timed(() => serverFirstPagePdf(file));
      expect(value.ok).toBe(false);
      expect(ms).toBeLessThan(2500);
      console.info(`hostile file ${index + 1}: refused in ${ms.toFixed(1)} ms`);
    }
  }, 30_000);

  it("one worker at a time: up to 4 wait their turn, more are answered busy", async () => {
    const page = await makePdf(1);
    const answers = await Promise.all(Array.from({ length: 6 }, () => serverFirstPagePdf(page)));
    expect(answers.filter((a) => a.ok)).toHaveLength(4);
    expect(answers.filter((a) => !a.ok && a.reason === "busy")).toHaveLength(2);
    expect((await serverFirstPagePdf(page)).ok).toBe(true);
  }, 20_000);
});

// BIZ-06 completion (owner (867) ב): a PDF is scanned by its FIRST page only. pdf-lib (MIT, pure JavaScript, no native
// binaries, runs in the browser and on Vercel's Node runtime; pinned 1.17.1) copies page 1 into a new one-page PDF, which is
// what the provider gets (Claude reads a PDF document block natively, so nothing is rendered). Run twice: in the browser on
// the person's file (up to 10 MB), so only one page is uploaded (a Server Action body is capped at 1 MB and a Vercel function
// body at 4.5 MB), and again on our server over what arrived, so a hand-made request can never send more than one page.
// Nothing here stores anything.

import { PDFDocument } from "pdf-lib";

import { isPdfBytes } from "./pdf-limits";

export { DOCUMENT_SCAN_PAGE_MAX_BYTES, DOCUMENT_SCAN_PDF_MAX_BYTES, isPdfBytes, pdfUsesObjectStreams } from "./pdf-limits";

/**
 * The first page of a PDF as a new one-page PDF, and how many pages the original had. Null when it is not a PDF, cannot be
 * read (a page-tree cycle overflows pdf-lib's walk and is caught here), is encrypted (pdf-lib refuses it) or has no page.
 */
export async function firstPagePdf(bytes: Uint8Array): Promise<{ bytes: Uint8Array; pages: number } | null> {
  if (!isPdfBytes(bytes)) return null;
  try {
    const source = await PDFDocument.load(bytes, { updateMetadata: false });
    const pages = source.getPageCount();
    if (pages < 1) return null;
    const out = await PDFDocument.create({ updateMetadata: false });
    const [page] = await out.copyPages(source, [0]);
    out.addPage(page);
    // no object streams: the server refuses a PDF that has them (pdfUsesObjectStreams), and our own cut must pass
    return { bytes: await out.save({ useObjectStreams: false }), pages };
  } catch {
    return null;
  }
}

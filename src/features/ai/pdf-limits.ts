// BIZ-06 completion (owner (867) ב): the PDF limits, apart from pdf-lib so the browser loads the library only when a PDF is
// chosen (the panel imports ./pdf-first-page dynamically).

/** The original PDF the browser accepts (owner (867) ב: up to 10 MB). */
export const DOCUMENT_SCAN_PDF_MAX_BYTES = 10 * 1024 * 1024;
/** The one-page PDF that is sent: the same cap as a scanned photo (under Next's 1 MB Server Action body). */
export const DOCUMENT_SCAN_PAGE_MAX_BYTES = 950_000;

/** "%PDF-" at the start (the browser's `type` is the sender's word only). */
export function isPdfBytes(bytes: Uint8Array): boolean {
  return bytes.length > 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d;
}

/**
 * Delta review (hostile PDFs): whether the PDF uses object streams (an object of /Type /ObjStm, the name read with its
 * #xx escapes decoded). Object streams hide many objects in one compressed stream, which is where a crafted file costs the
 * most to parse; the browser's own cut (firstPagePdf, saved without object streams) never has one, so the server refuses
 * such a file before pdf-lib reads it ("צלמו את העמוד"). A byte scan, linear in the size.
 */
export function pdfUsesObjectStreams(bytes: Uint8Array): boolean {
  let text = "";
  for (let i = 0; i < bytes.length; i += 65536) text += String.fromCharCode(...bytes.subarray(i, i + 65536));
  for (const match of text.matchAll(/\/((?:[A-Za-z0-9]|#[0-9A-Fa-f]{2}){4,12})/g)) {
    const name = match[1].replace(/#([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
    if (name === "ObjStm") return true;
  }
  return false;
}

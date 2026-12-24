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

/** At most this many indirect objects ("n g obj") in a PDF the server reads; a one-page cut holds far fewer. */
export const DOCUMENT_SCAN_PDF_MAX_OBJECTS = 5000;

/**
 * Delta reviews (hostile PDFs): whether the server refuses a PDF unread ("צלמו את העמוד"). pdf-lib decodes, at load, every
 * object stream (/Type /ObjStm) and every cross-reference stream (/Type /XRef, and a hybrid file's /XRefStm), following
 * any filter chain; a crafted file of a few KB can cost seconds and gigabytes there. So, with every name read with its #xx
 * escapes decoded, a PDF is refused when it names ObjStm, XRef or XRefStm (an xref stream's /DecodeParms predictor is
 * therefore never reached), gives any /Filter as an array (a chain), or declares more than DOCUMENT_SCAN_PDF_MAX_OBJECTS
 * objects. The browser's own cut (firstPagePdf: no object streams, a classic xref table) never has any of these, unless
 * the page itself held a stream with a filter chain (accepted: such a page is photographed). A byte scan, linear in the size.
 */
export function pdfRefusedUnread(bytes: Uint8Array): boolean {
  let text = "";
  for (let i = 0; i < bytes.length; i += 65536) text += String.fromCharCode(...bytes.subarray(i, i + 65536));
  const decode = (raw: string) => raw.replace(/#([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  // a PDF name: "/" then regular characters (anything but whitespace and the delimiters ()<>[]{}/%)
  const NAME = /\/([^\s()<>[\]{}/%]{0,127})/g;
  for (const match of text.matchAll(NAME)) {
    const name = decode(match[1]);
    if (name === "ObjStm" || name === "XRef" || name === "XRefStm") return true;
    if (name === "Filter") {
      const after = text.slice(match.index + match[0].length, match.index + match[0].length + 64).replace(/^(?:\s|%[^\r\n]*)*/, "");
      if (after.startsWith("[")) return true;
    }
  }
  const objects = /\d+\s+\d+\s+obj\b/g;
  for (let count = 0; objects.exec(text) !== null; ) {
    count += 1;
    if (count > DOCUMENT_SCAN_PDF_MAX_OBJECTS) return true;
  }
  return false;
}

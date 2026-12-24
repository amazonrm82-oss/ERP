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

// PDF whitespace (ISO 32000 7.2.2): NUL, tab, line feed, form feed, carriage return, space
function isWhite(b: number): boolean {
  return b === 0x00 || b === 0x09 || b === 0x0a || b === 0x0c || b === 0x0d || b === 0x20;
}
// the delimiters ( ) < > [ ] { } / %
function isDelimiter(b: number): boolean {
  return b === 0x28 || b === 0x29 || b === 0x3c || b === 0x3e || b === 0x5b || b === 0x5d || b === 0x7b || b === 0x7d || b === 0x2f || b === 0x25;
}
function hexValue(b: number): number {
  if (b >= 0x30 && b <= 0x39) return b - 0x30;
  if (b >= 0x41 && b <= 0x46) return b - 0x37;
  if (b >= 0x61 && b <= 0x66) return b - 0x57;
  return -1;
}
const NAME_KEEP = 32;

/**
 * Review of d85f1292 (hostile PDFs): a cheap FIRST filter only; the real guard is the isolated worker
 * (src/features/ai/pdf-first-page-server.ts) with a memory cap and a hard time limit. A hand-written tokenizer, one pass
 * over the bytes with no backtracking: PDF whitespace includes NUL and comments ("%" to the end of the line) count as
 * whitespace; names are read with their #xx escapes decoded. A PDF is refused when it names ObjStm, XRef or XRefStm
 * (object and cross-reference streams, which pdf-lib decodes at load), when a /Filter is followed by anything but one
 * name (an array is a filter chain; an indirect reference hides one), or when one object number is named in /Kids
 * twice anywhere in the file (a page tree that is not a tree: a DAG walked many times over). The browser's own cut
 * (no object streams, a classic xref table, a page tree of one page) never has any of these. Strings and stream bytes
 * are tokenized like the rest, so their text can only cause a refusal, never hide one (accepted).
 */
export function pdfRefusedUnread(bytes: Uint8Array): boolean {
  const n = bytes.length;
  let afterFilter = false;
  let inKids = false;
  let kidsDepth = 0;
  let previous = ""; // the two regular tokens before the current one, for "n g R" inside /Kids
  let beforePrevious = "";
  const kids = new Set<string>();
  let i = 0;
  while (i < n) {
    const b = bytes[i];
    if (isWhite(b)) {
      i += 1;
      continue;
    }
    if (b === 0x25) {
      // a comment runs to the end of the line
      while (i < n && bytes[i] !== 0x0a && bytes[i] !== 0x0d) i += 1;
      continue;
    }
    if (b === 0x2f) {
      // a name
      i += 1;
      let name = "";
      let length = 0;
      while (i < n && !isWhite(bytes[i]) && !isDelimiter(bytes[i])) {
        let c = bytes[i];
        if (c === 0x23 && i + 2 < n && hexValue(bytes[i + 1]) >= 0 && hexValue(bytes[i + 2]) >= 0) {
          c = hexValue(bytes[i + 1]) * 16 + hexValue(bytes[i + 2]);
          i += 3;
        } else {
          i += 1;
        }
        if (length < NAME_KEEP) name += String.fromCharCode(c);
        length += 1;
      }
      if (afterFilter) afterFilter = false; // one name after /Filter: a single filter
      if (length <= NAME_KEEP && (name === "ObjStm" || name === "XRef" || name === "XRefStm")) return true;
      if (name === "Filter" && length === 6) afterFilter = true;
      if (name === "Kids" && length === 4 && !inKids) {
        inKids = true;
        kidsDepth = 0;
      }
      previous = beforePrevious = "";
      continue;
    }
    if (afterFilter) return true; // anything but a name after /Filter
    if (b === 0x5b || b === 0x5d) {
      if (inKids) {
        kidsDepth += b === 0x5b ? 1 : -1;
        if (kidsDepth <= 0 && b === 0x5d) inKids = false;
      }
      previous = beforePrevious = "";
      i += 1;
      continue;
    }
    if (isDelimiter(b)) {
      // ( ) < > { } as single tokens; inside /Kids anything but refs ends the array's reading
      if (inKids && kidsDepth === 0) inKids = false;
      previous = beforePrevious = "";
      i += 1;
      continue;
    }
    // a regular token
    const start = i;
    while (i < n && !isWhite(bytes[i]) && !isDelimiter(bytes[i])) i += 1;
    if (inKids && kidsDepth > 0) {
      const token = i - start <= 12 ? String.fromCharCode(...bytes.subarray(start, i)) : "#";
      if (token === "R" && /^\d+$/.test(previous) && /^\d+$/.test(beforePrevious)) {
        const ref = `${Number(beforePrevious)} ${Number(previous)}`; // "03" and "3" are one object
        if (kids.has(ref)) return true;
        kids.add(ref);
        previous = beforePrevious = "";
      } else {
        beforePrevious = previous;
        previous = token;
      }
    } else if (inKids && kidsDepth === 0) {
      inKids = false; // /Kids given by reference: the worker judges it
    }
  }
  return afterFilter;
}

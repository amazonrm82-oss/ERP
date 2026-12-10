import type { PdfDocument, PdfLine } from "@/features/pdf/document";

import { momentParts } from "./locales/types";
import { BASE_LOCALE, customerFormat, localeFile, type CustomerLocale } from "./locale";
import { customerTexts } from "./texts";

// HEB-07, owner (681) ב: the PDFs a customer gets (a quote as sent and signed, an order, a statement, a signed document)
// are made in the customer's language: the fixed words, dates and amounts of its file in ./locales, laid out in its
// direction. What the business typed (titles, line names, notes, terms, the document's text) is printed exactly as typed.
// A file already stored in Hebrew stays as it is. The base language adds nothing, so a Hebrew PDF is drawn as before.

/**
 * HEB-07 (681) ב: the language a stored PDF is made in. A first file follows the customer's language; a remake replaces a
 * file that was already stored, and a stored (Hebrew) PDF is never made again in another language, so it stays Hebrew.
 */
export function pdfLocaleFor(remake: boolean, customer: CustomerLocale | undefined): CustomerLocale {
  return remake ? BASE_LOCALE : (customer ?? BASE_LOCALE);
}

/** The document fields of a language other than the base: direction, language and the page footer's words. */
export function pdfLocaleFields(locale: CustomerLocale = BASE_LOCALE): Pick<PdfDocument, "direction" | "lang" | "pageLabel"> {
  if (locale === BASE_LOCALE) return {};
  const file = localeFile(locale);
  return { direction: file.dir, lang: file.tag, pageLabel: file.texts.pdf.pageOf };
}

/** The words, formats and dates a PDF builder needs, in one language. */
export function pdfWords(locale: CustomerLocale = BASE_LOCALE) {
  const texts = customerTexts(locale);
  return {
    texts,
    f: customerFormat(locale),
    /** DD.MM.YYYY of a moment in a zone */
    shortDay: (at: Date, timeZone: string) => {
      const p = momentParts(at, timeZone);
      return `${p.day}.${p.month}.${p.year}`;
    },
    /** "DD.MM.YYYY <at> HH:MM" of a moment in a zone (a signature's time) */
    moment: (at: string, timeZone: string) => {
      const p = momentParts(new Date(at), timeZone);
      return texts.pdf.moment(`${p.day}.${p.month}.${p.year}`, `${p.hour}:${p.minute}`);
    },
  };
}

/**
 * Owner (680) ב on a PDF: under a legal wording printed in Hebrew (the binding one, as agreed to), a file in another language
 * prints its draft translation and the line that the Hebrew wording is the binding one. Nothing in Hebrew.
 */
export function legalTranslationLines(legal: { draftLabel: string | null; binding: string | null }, translation: string | null): PdfLine[] {
  if (!legal.draftLabel || !translation) return [];
  const lines: PdfLine[] = [{ text: `${legal.draftLabel} ${translation}`, muted: true, size: 8.5 }];
  if (legal.binding) lines.push({ text: legal.binding, muted: true, size: 8.5, bold: true });
  return lines;
}

/** Characters a file system refuses, squeezed spaces, at most 150 characters, then ".pdf". */
export function pdfFileName(base: string): string {
  return `${base.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 150)}.pdf`;
}

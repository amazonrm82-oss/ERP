import type { PdfDocument, PdfLine } from "@/features/pdf/document";

import { momentParts } from "./locales/types";
import { BASE_LOCALE, customerFormat, isCustomerLocale, localeFile, type CustomerLocale } from "./locale";
import { customerTexts } from "./texts";

// HEB-07, owner (681) ב: the PDFs a customer gets (a quote as sent and signed, an order, a statement, a signed document)
// are made in the customer's language: the fixed words, dates and amounts of its file in ./locales, laid out in its
// direction. What the business typed (titles, line names, notes, terms, the document's text) is printed exactly as typed.
// A file already stored in Hebrew stays as it is. The base language adds nothing, so a Hebrew PDF is drawn as before.

/**
 * HEB-07 (681) ב, owner (690) ב: the language a stored PDF is made in. A first file follows the customer's language; a
 * remake replaces a file that was already stored, so it is made again in the language that file was ORIGINALLY made in
 * (`kept`: public.pdf_kept_locale's answer, 021471; anything we have no file for is Hebrew), whatever the customer prefers
 * today. When no language was kept (a file made before 021471), the database answers the document's customer's language
 * (wave 4 completion item 16, _customer_locale_send_time.sql), so such a remake follows the customer as its first file would.
 */
export function pdfLocaleFor(remake: boolean, customer: CustomerLocale | undefined, kept?: unknown): CustomerLocale {
  return remake ? keptPdfLocale(kept) : (customer ?? BASE_LOCALE);
}

/** Owner (690) ב: a kept language as one we have a file for; null, unknown or anything else is Hebrew. */
export function keptPdfLocale(value: unknown): CustomerLocale {
  return isCustomerLocale(value) ? value : BASE_LOCALE;
}

/**
 * Owner (690) ב: the request header our server sends with a staff PDF writer (public.quote_pdf_store, quote_signed_pdf_store,
 * order_pdf_store, signature_pdf_store): the language it rendered the file in, kept on the files row (files.pdf_locale). The
 * customer's writers never send it: there the database decides.
 */
export const PDF_LOCALE_HEADER = "x-crm-pdf-locale";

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

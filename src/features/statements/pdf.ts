// BAL-04 (owner, 1 November 2026, answer (2) א): the customer's statement as a PDF, made on our server for each request and
// never stored or counted in the PDF quota. Two documents in the shape of src/features/pdf:
// - the customer's: exactly what the statement page shows (public.statement_public's answer: the open debt documents, the
//   payments of the last 12 months, the totals, the credit, the bank details while the design shows them, the business's
//   details per the design). The answer holds no ids, and neither does the file.
// - the staff's (owner, 2 November 2026, answer (36) ב): exactly the customer's document, from public.statement_staff_view (the
//   same answer read with the user's session); the bank details only for owners and admins while the statement's switch is on
//   (answer (35) א); anyone else gets the line STATEMENT_BANK_ELSEWHERE in their place while the switch is on; with the switch
//   off neither (lead's decision, 2 November 2026: the line only where it is true).
// HEB-07 (681) ב: in the customer's language (`locale`), as the statement page; Hebrew (the default) is drawn as before.
// Pure, so it is unit tested (tests/unit/statement-pdf.test.ts reads a real file back).

import type { CustomerLocale } from "@/features/customer-locale/locale";
import { pdfLocaleFields, pdfWords } from "@/features/customer-locale/pdf";
import { relabel } from "@/features/customer-locale/texts";
import { ltr, type PdfBlock, type PdfDocument, type PdfLine, type PdfLogo, type PdfRow } from "@/features/pdf/document";
import type { DocumentBank } from "@/features/quotes/bank";
import { bankPdfText } from "@/features/quotes/pdf";

import type { PublicStatement } from "./public";

/** The business's details on the letterhead, as the statement page shows them (the design already decided what is there). */
export type StatementBusiness = PublicStatement["business"];

/** The staff's file in place of the bank details they may not see (owner, 2 November 2026, answer (35) א). */
export const STATEMENT_BANK_ELSEWHERE = "פרטי הבנק מופיעים בדף שהלקוח רואה";

/** The line in place of the bank details in a language (STATEMENT_BANK_ELSEWHERE in Hebrew). */
export const statementBankElsewhere = (locale?: CustomerLocale): string => pdfWords(locale).texts.pdf.bankElsewhere;

// direction marks and embeddings/isolates (U+200E, U+200F, U+202A-U+202E, U+2066-U+2069) and zero-width characters
// (U+200B-U+200D, U+2060, U+FEFF): a name the customer typed could otherwise show a different name or extension
const INVISIBLE = /[​-‏‪-‮⁠⁦-⁩﻿]/g;

/** Characters a file system refuses, invisible ones, and a length a download dialog keeps (code points, so no half emoji). */
function fileName(base: string): string {
  const clean = base
    .replace(INVISIBLE, "")
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return `${[...clean].slice(0, 150).join("").trim()}.pdf`;
}

/** "דף חשבון - <customer> - 01.11.2026.pdf" (the day as DD.MM.YYYY, from the business's today). */
export function statementPdfFileName(customerName: string | null, today: string, locale?: CustomerLocale): string {
  const [y, m, d] = today.split("-");
  const date = y && m && d ? `${d}.${m}.${y}` : today;
  // the customer's part is cut first (by code points, after cleaning), so the day always stays in the name
  const customer = [...(customerName ?? "").replace(INVISIBLE, "").replace(/\s+/g, " ").trim()].slice(0, 100).join("").trim();
  return fileName([pdfWords(locale).texts.pdf.statementFile, customer || null, date].filter(Boolean).join(" - "));
}

const STATEMENT_COLUMN_WIDTHS = [26, 14, 14, 14, 14, 18] as const;

/**
 * The customer's statement page as a PDF: the same content, the same words, no ids. The staff's file is the same document;
 * `bankLine` stands in for bank details the reader may not see (only when `data.bank` is null).
 */
export function publicStatementPdfDocument(data: PublicStatement, logo: PdfLogo | null, bankLine: string | null = null, locale?: CustomerLocale): PdfDocument {
  const { texts, f } = pdfWords(locale);
  const t = texts.statement;
  const doc = texts.doc;
  const p = texts.pdf;
  const day = (iso: string | null) => (iso ? f.date(`${iso}T12:00:00Z`) : "");
  const documentName = (title: string, number: string | null) => {
    const name = relabel(locale ?? "he", "documentTypes", title);
    return number ? `${name} ${ltr(number)}` : name;
  };
  const lineNote = (line: { imported: boolean; overdueDays: number }) => (line.imported ? t.imported : t.late(line.overdueDays));

  const from: PdfLine[] = [];
  // the name always: without a logo or details the file still says whose it is (the page shows it the same way)
  from.push({ text: data.business.name, bold: true, size: 11 });
  if (data.business.legalName) from.push({ text: data.business.legalName });
  if (data.business.taxId) from.push({ text: `${doc.taxId} ${ltr(data.business.taxId)}` });
  if (data.business.address) from.push({ text: data.business.address });
  if (data.business.phone) from.push({ text: ltr(data.business.phone) });
  if (data.business.email) from.push({ text: ltr(data.business.email) });

  const meta: PdfLine[] = [];
  if (data.customerName) meta.push({ text: `${t.to}${data.customerName}`, bold: true });
  meta.push({ text: t.asOf(day(data.today)), muted: true });

  const blocks: PdfBlock[] = [];

  const totals: Array<{ label: string; value: string; strong?: boolean }> = [
    { label: t.open, value: f.money(data.openAgorot), strong: true },
    { label: t.overdue, value: f.money(data.overdueAgorot) },
  ];
  if (data.creditAgorot > 0) totals.push({ label: t.credit, value: f.money(data.creditAgorot) });
  blocks.push({ kind: "totals", rows: totals, notes: data.creditAgorot > 0 ? [t.creditNote] : [] });

  if (data.lines.length === 0) {
    blocks.push({ kind: "paragraph", text: t.noDebts, bold: true });
  } else {
    blocks.push({ kind: "heading", text: t.openDocs });
    const titles = [t.docCol, t.dateCol, t.dueCol, t.amountCol, t.balanceCol, t.lateCol];
    const aligns = ["start", "start", "start", "end", "end", "start"] as const;
    const rows: PdfRow[] = data.lines.map((line) => ({
      cells: [
        { text: documentName(line.title, line.number), bold: true },
        day(line.docDate),
        day(line.dueDate),
        f.money(line.amountAgorot),
        { text: f.money(line.balanceAgorot), bold: true },
        lineNote(line) ?? "",
      ],
    }));
    rows.push({ cells: [{ text: t.totalToPay, bold: true }, "", "", "", { text: f.money(data.openAgorot), bold: true }, ""] });
    blocks.push({
      kind: "table",
      label: t.openDocs,
      columns: titles.map((title, i) => ({ title, width: STATEMENT_COLUMN_WIDTHS[i], align: aligns[i] })),
      rows,
    });
    const more = t.moreDocs(data.more);
    if (more) blocks.push({ kind: "paragraph", text: more, muted: true });
  }

  blocks.push({ kind: "heading", text: t.paymentsTitle });
  blocks.push({
    kind: "table",
    label: p.statementPaymentsTable,
    columns: [
      { title: t.dateCol, width: 30, align: "start" },
      { title: t.methodCol, width: 45, align: "start" },
      { title: t.amountCol, width: 25, align: "end" },
    ],
    rows: data.payments.map((payment) => ({ cells: [day(payment.paidOn), relabel(locale ?? "he", "paymentMethods", payment.method), f.money(payment.amountAgorot)] })),
    empty: t.noPayments,
  });
  const morePayments = t.morePayments(data.paymentsMore);
  if (morePayments) blocks.push({ kind: "paragraph", text: morePayments, muted: true });

  // the bank details, or (the staff's file only) the line that stands in their place; nothing when there is neither
  const bank: DocumentBank | null = data.bank;
  if (bank) blocks.push({ kind: "section", title: doc.bankTitle, text: bankPdfText(bank, locale) });
  else if (bankLine) blocks.push({ kind: "section", title: doc.bankTitle, text: bankLine });

  return {
    title: p.statementTitle(data.customerName),
    heading: t.title,
    color: data.color,
    logo,
    from,
    meta,
    blocks,
    closing: `${t.footerA}${data.business.name}${t.footerB}`,
    pageNote: p.statementPageNote(day(data.today)),
    ...pdfLocaleFields(locale),
  };
}

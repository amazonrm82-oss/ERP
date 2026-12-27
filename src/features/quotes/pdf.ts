// QUO-06: a quote as a PDF document (src/features/pdf), the same content as the paper and screen document of QUO-05
// (components/quote-document.tsx): logo, business details, customer, lines with groups, stored totals (never added up
// here), the payment schedule, notes, terms and the design's header and footer texts. Pure, so it is unit tested.
// HEB-07 (681) ב: in the customer's language (`locale`): the fixed words, dates and amounts of its dictionary and its
// direction; what the business typed is printed as typed. Hebrew (the default) is drawn exactly as before.

import { pdfFileName, pdfLocaleFields, pdfWords } from "@/features/customer-locale/pdf";
import type { CustomerLocale } from "@/features/customer-locale/locale";
import { ltr, type PdfBlock, type PdfDocument, type PdfLine, type PdfLogo, type PdfRow } from "@/features/pdf/document";
import { bundlePartsText } from "@/features/products/bundle";
import type { CustomerFormat } from "@/features/customer-locale/locales/types";

import { bankRows, type DocumentBank } from "./bank";
import type { QuoteDocumentData } from "./design-server";
import type { QuoteLine } from "./queries";
import { percentText } from "./schedule";
import { groupSubtotals, isCounted } from "./totals";
import { alternativeTotals, lineAlternativeName, quoteAlternatives } from "./alternatives";

function discountText(line: QuoteLine, f: CustomerFormat): string {
  if (line.discountBp) return `${f.number(line.discountBp / 100)}%`;
  if (line.discountAgorot) return f.money(line.discountAgorot);
  return "";
}

function lineNotes(line: QuoteLine, accepted: boolean, locale: CustomerLocale | undefined, names?: string[] | null): string | null {
  const { texts, f } = pdfWords(locale);
  const q = texts.quoteDoc;
  const p = texts.pdf;
  // QUO-09: on the signed PDF an optional line says whether the customer chose it
  const optional = accepted ? (line.optionalSelected ? p.optionalChosen : p.optionalNotChosen) : line.optionalSelected ? q.optionalIn : q.optionalOut;
  // QUO-21: a line of an alternative names it (on the signed PDF, also whether it was chosen)
  const alternative = lineAlternativeName(line, names);
  const optionalText = alternative ? [q.alternative(alternative), accepted ? optional : null].filter(Boolean).join(", ") : optional;
  const notes = [line.isOptional ? optionalText : null, line.billing !== "one_time" ? texts.doc.billing(line.billing) : null].filter(Boolean);
  const recipient = line.recipientName?.trim();
  const parts = [
    line.description?.trim() || null,
    // PKG-06 (owner (156) א): the punch card's service recipient, the name as sent
    recipient ? texts.doc.servedFor(recipient) : null,
    notes.length > 0 ? notes.join(", ") : null,
    // PRD-09: an itemised bundle lists its parts under the line, without prices
    bundlePartsText(line.bundleDisplay, line.bundleParts, line.quantity, f.number),
  ].filter(Boolean);
  return parts.length > 0 ? parts.join("\n") : null;
}

/** The file's name, as the customer and the business see it in their downloads. */
export function quotePdfFileName(numberDisplay: string | null, title: string, locale?: CustomerLocale): string {
  return pdfFileName(pdfWords(locale).texts.pdf.quoteFile(numberDisplay, title));
}

/**
 * QUO-06 follow-up (owner, 26 October 2026, answer 3): the line at the bottom of a PDF the server made again from the stored
 * data (a file kept before the fingerprint existed): the remake day in the business's zone, DD.MM.YYYY.
 */
export function remadeNote(at: Date, timeZone: string, locale?: CustomerLocale): string {
  const words = pdfWords(locale);
  return words.texts.pdf.remadeOn(words.shortDay(at, timeZone));
}

/** TAX-02: the bank block of a PDF, one row a line; numbers kept left to right. */
export function bankPdfText(bank: DocumentBank, locale?: CustomerLocale): string {
  const labels = pdfWords(locale).texts.doc.bankRow;
  return bankRows(bank)
    .map((row) => `${labels[row.key] ?? row.label}: ${row.number ? ltr(row.value) : row.value}`)
    .join("\n");
}

export function quotePdfDocument(
  data: QuoteDocumentData,
  logo: PdfLogo | null,
  // accepted: QUO-09's signed PDF (the lines and totals as the customer accepted them)
  options: { remadeNote?: string | null; accepted?: boolean; locale?: CustomerLocale } = {},
): PdfDocument {
  const accepted = options.accepted === true;
  const { texts, f } = pdfWords(options.locale);
  const t = texts.doc;
  const q = texts.quoteDoc;
  const p = texts.pdf;
  const { design, business, customer, quote, lines } = data;
  const schedule = data.schedule ?? [];
  const sums = groupSubtotals(lines);
  const vatWord = quote.pricesIncludeVat ? t.withVat : t.beforeVat;
  const showVat = quote.noVatReason === null && quote.vatRateBp !== null && quote.vatRateBp > 0;
  const optionalOut = lines.some((line) => line.kind === "item" && line.isOptional && !line.alternative && !line.optionalSelected);

  const from: PdfLine[] = [];
  if (design.showBusinessDetails) {
    from.push({ text: business.name, bold: true, size: 11 });
    if (business.taxId) from.push({ text: `${t.taxId} ${ltr(business.taxId)}` });
    if (business.address) from.push({ text: business.address });
    if (business.phone) from.push({ text: ltr(business.phone) });
    if (business.email) from.push({ text: ltr(business.email) });
  } else if (!logo) {
    // without a logo or details the document still says whose it is
    from.push({ text: business.name, bold: true, size: 11 });
  }

  const meta: PdfLine[] = [];
  if (quote.status === "draft") meta.push({ text: t.draftNoNumber });
  else if (quote.numberDisplay) meta.push({ text: `${t.number} ${ltr(quote.numberDisplay)}`, bold: true });
  meta.push({ text: t.date(f.date(quote.quoteDate)) });
  if (quote.validUntil) meta.push({ text: q.validUntil(f.date(quote.validUntil)) });

  const blocks: PdfBlock[] = [];
  if (design.headerText) blocks.push({ kind: "paragraph", text: design.headerText, size: 10 });

  const to: PdfLine[] = [{ text: t.to, muted: true }];
  if (customer) {
    to.push({ text: customer.name, bold: true, size: 10.5 });
    if (customer.attention) to.push({ text: `${t.attention} ${customer.attention}` });
    if (customer.taxId) to.push({ text: `${t.customerId} ${ltr(customer.taxId)}` });
    if (customer.address) to.push({ text: customer.address });
    if (customer.email) to.push({ text: ltr(customer.email) });
  } else {
    to.push({ text: "—" });
  }
  blocks.push({ kind: "columns", start: to, end: [{ text: quote.title, bold: true, size: 12.5 }] });

  const rows: PdfRow[] = lines.map((line) =>
    line.kind === "group"
      ? { group: true, cells: [line.name, f.money(sums.get(line.id) ?? 0)] }
      : {
          cells: [
            { text: line.name, bold: true, sub: lineNotes(line, accepted, options.locale, quote.alternativeNames) ?? undefined },
            `${f.number(line.quantity)}${line.unitName ? ` ${line.unitName}` : ""}`,
            f.money(line.unitPriceAgorot),
            discountText(line, f),
            { text: f.money(line.totalAgorot), bold: isCounted(line), muted: !isCounted(line) },
          ],
        },
  );
  blocks.push({
    kind: "table",
    label: q.caption(vatWord),
    columns: [
      { title: t.description, width: 42, align: "start" },
      { title: t.quantity, width: 12, align: "end" },
      { title: t.unitPrice, width: 16, align: "end" },
      { title: t.discount, width: 12, align: "end" },
      { title: t.amount, width: 18, align: "end" },
    ],
    rows,
    empty: q.noLines,
  });

  const totals: Array<{ label: string; value: string; strong?: boolean }> = [{ label: t.linesSum(vatWord), value: f.money(quote.subtotalAgorot) }];
  if (quote.discountTotalAgorot > 0) totals.push({ label: t.discount, value: `−${f.money(quote.discountTotalAgorot)}` });
  totals.push({ label: t.beforeVatLabel, value: f.money(quote.netTotalAgorot) });
  if (showVat) totals.push({ label: `${t.vat} ${f.rate(quote.vatRateBp ?? 0)}`, value: f.money(quote.vatAgorot) });
  totals.push({ label: q.totalToPay, value: f.money(quote.totalAgorot), strong: true });
  const notes = [
    quote.noVatReason ? q.noVat(quote.noVatReason, quote.noVatNote) : null,
    optionalOut ? (accepted ? p.optionalOutAccepted : q.optionalOutNote) : null,
  ].filter((note): note is string => note !== null);
  blocks.push({ kind: "totals", rows: totals, notes });

  // QUO-21: each alternative with its total (the summary above is the one accepted; before that, owner (927) ב, it leaves the
  // alternatives out)
  const alternatives = quoteAlternatives(quote.alternativeNames, lines);
  if (alternatives.length > 0) {
    const extras = lines.filter((line) => line.kind === "item" && line.isOptional && !line.alternative && line.optionalSelected).map((line) => line.id);
    const altTotals = alternativeTotals(quote, lines, alternatives, extras);
    const text = alternatives.map((a) => `${a.name}: ${altTotals.get(a.key) == null ? "—" : f.money(altTotals.get(a.key) ?? 0)}`);
    if (!accepted) text.push(q.alternativesNote);
    blocks.push({ kind: "section", title: q.alternativesTitle, text: text.join("\n") });
  }

  // GAP-09: the payment schedule, each step with its share of the total; with alternatives not chosen yet (review of (927))
  // the shares only, and a line that the amounts follow the chosen alternative
  if (schedule.length > 0) {
    const sharesOnly = alternatives.length > 0 && !accepted;
    blocks.push({ kind: "heading", text: t.scheduleTitle });
    blocks.push({
      kind: "table",
      label: t.scheduleTitle,
      columns: sharesOnly
        ? [
            { title: p.scheduleStep, width: 52, align: "start" },
            { title: p.scheduleDue, width: 30, align: "start" },
            { title: p.schedulePercent, width: 18, align: "end" },
          ]
        : [
            { title: p.scheduleStep, width: 46, align: "start" },
            { title: p.scheduleDue, width: 24, align: "start" },
            { title: p.schedulePercent, width: 12, align: "end" },
            { title: p.scheduleAmount, width: 18, align: "end" },
          ],
      rows: schedule.map((step) => ({
        cells: [
          { text: step.name, bold: true },
          [step.dueDate ? f.date(`${step.dueDate}T12:00:00Z`) : null, step.milestone].filter(Boolean).join(", "),
          percentText(step.percentBp),
          ...(sharesOnly ? [] : [f.money(step.amountAgorot)]),
        ],
      })),
    });
    if (sharesOnly) blocks.push({ kind: "paragraph", text: q.scheduleAlternativesNote, muted: true });
  }
  // TAX-02: the bank details stored when the quote was sent, while the design shows them
  const bank = design.showBankDetailsQuote ? quote.bankDetails : null;
  if (bank) blocks.push({ kind: "section", title: t.bankTitle, text: bankPdfText(bank, options.locale) });
  if (quote.notes) blocks.push({ kind: "section", title: t.notes, text: quote.notes });
  if (quote.terms) blocks.push({ kind: "section", title: t.terms, text: quote.terms });

  return {
    title: p.quoteTitle(quote.numberDisplay, quote.title),
    heading: q.heading,
    color: data.color,
    logo,
    from,
    meta,
    blocks,
    closing: design.footerText,
    // only a remade file carries it; a first PDF never does
    footerNote: options.remadeNote ?? null,
    pageNote: quote.numberDisplay ? p.quotePageNote(quote.numberDisplay) : null,
    ...pdfLocaleFields(options.locale),
  };
}

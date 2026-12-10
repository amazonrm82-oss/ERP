// ORD-05 PDF (owner, 1 November 2026, answer (1) ב): an order confirmation as a PDF document (src/features/pdf), the same
// content as the paper and screen document of ORD-05 part one (components/order-document.tsx): logo, business details,
// customer, delivery date and shipping address, lines with groups, stored totals (never added up here), the payment
// schedule, the bank details stored with the order, notes and the design's header and footer texts. It says "אינו חשבונית
// מס" under the title, by the total and at the foot of every page. Pure, so it is unit tested.
// HEB-07 (681) ב: in the customer's language (`locale`); what the business typed is printed as typed. Hebrew (the default)
// is drawn exactly as before.

import type { CustomerLocale } from "@/features/customer-locale/locale";
import type { CustomerFormat } from "@/features/customer-locale/locales/types";
import { pdfFileName, pdfLocaleFields, pdfWords } from "@/features/customer-locale/pdf";
import { ltr, type PdfBlock, type PdfDocument, type PdfLine, type PdfLogo, type PdfRow } from "@/features/pdf/document";
import { bundlePartsText } from "@/features/products/bundle";
import { BILLING_LABELS } from "@/features/products/schema";
import { bankPdfText } from "@/features/quotes/pdf";
import { percentText } from "@/features/quotes/schedule";
import { groupSubtotals } from "@/features/quotes/totals";

import type { OrderDocumentData } from "./document-server";
import type { Order, OrderLine } from "./queries";

/** The words the order document carries on its face (= NOT_A_TAX_INVOICE of components/order-document.tsx; unit test). */
export const ORDER_PDF_NOT_A_TAX_INVOICE = "אינו חשבונית מס";

function discountText(line: OrderLine, f: CustomerFormat): string {
  if (line.discountBp) return `${f.number(line.discountBp / 100)}%`;
  if (line.discountAgorot) return f.money(line.discountAgorot);
  return "";
}

function lineNotes(line: OrderLine, locale: CustomerLocale | undefined): string | null {
  const { texts, f } = pdfWords(locale);
  const billing = line.billing !== "one_time" && line.billing in BILLING_LABELS ? texts.doc.billing(line.billing as keyof typeof BILLING_LABELS) : null;
  const recipient = line.recipientName?.trim();
  // PRD-09: an itemised bundle lists its parts under the line, without prices
  // PKG-06 (owner (156) א): the punch card's service recipient, the name as sent
  const parts = [
    line.description?.trim() || null,
    recipient ? texts.doc.servedFor(recipient) : null,
    billing,
    bundlePartsText(line.bundleDisplay, line.bundleParts, line.quantity, f.number),
  ].filter(Boolean);
  return parts.length > 0 ? parts.join("\n") : null;
}

/** The file's name, as the customer and the business see it in their downloads. */
export function orderPdfFileName(numberDisplay: string | null, locale?: CustomerLocale): string {
  return pdfFileName(pdfWords(locale).texts.pdf.orderFile(numberDisplay));
}

/** "Not a tax invoice" when the words stand alone (Hebrew has no capitals: the same text). */
const standalone = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export function orderPdfDocument(
  data: OrderDocumentData,
  logo: PdfLogo | null,
  // HEB-07 (681) ב: the customer's language (Hebrew = as before)
  options: { remadeNote?: string | null; locale?: CustomerLocale } = {},
): PdfDocument {
  const { texts, f } = pdfWords(options.locale);
  const t = texts.doc;
  const o = texts.orderDoc;
  const p = texts.pdf;
  const notInvoice = o.notTaxInvoice;
  const { design, business, customer, order, lines } = data;
  const schedule = data.schedule ?? [];
  const sums = groupSubtotals(lines.map((line) => ({ ...line, isOptional: false, optionalSelected: false })));
  const vatWord = order.pricesIncludeVat ? t.withVat : t.beforeVat;
  const showVat = order.noVatReason === null && order.vatRateBp !== null && order.vatRateBp > 0;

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

  const meta: PdfLine[] = [{ text: standalone(notInvoice), bold: true }];
  if (order.numberDisplay) meta.push({ text: `${t.number} ${ltr(order.numberDisplay)}`, bold: true });
  else meta.push({ text: t.draftNoNumber });
  meta.push({ text: t.date(f.date(order.orderDate)) });
  if (order.deliveryDate) meta.push({ text: o.delivery(f.date(order.deliveryDate)) });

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
  const shipping: PdfLine[] = order.shippingAddress ? [{ text: o.shipping, muted: true }, { text: order.shippingAddress }] : [];
  blocks.push({ kind: "columns", start: to, end: shipping });

  const rows: PdfRow[] = lines.map((line) =>
    line.kind === "group"
      ? { group: true, cells: [line.name, f.money(sums.get(line.id) ?? 0)] }
      : {
          cells: [
            { text: line.name, bold: true, sub: lineNotes(line, options.locale) ?? undefined },
            `${f.number(line.quantity)}${line.unitName ? ` ${line.unitName}` : ""}`,
            f.money(line.unitPriceAgorot),
            discountText(line, f),
            { text: f.money(line.totalAgorot), bold: true },
          ],
        },
  );
  blocks.push({
    kind: "table",
    label: o.caption(vatWord),
    columns: [
      { title: t.description, width: 42, align: "start" },
      { title: t.quantity, width: 12, align: "end" },
      { title: t.unitPrice, width: 16, align: "end" },
      { title: t.discount, width: 12, align: "end" },
      { title: t.amount, width: 18, align: "end" },
    ],
    rows,
    empty: o.noLines,
  });

  const totals: Array<{ label: string; value: string; strong?: boolean }> = [{ label: t.linesSum(vatWord), value: f.money(order.subtotalAgorot) }];
  if (order.discountTotalAgorot > 0) totals.push({ label: t.discount, value: `−${f.money(order.discountTotalAgorot)}` });
  totals.push({ label: t.beforeVatLabel, value: f.money(order.netTotalAgorot) });
  if (showVat) totals.push({ label: `${t.vat} ${f.rate(order.vatRateBp ?? 0)}`, value: f.money(order.vatAgorot) });
  totals.push({ label: o.total, value: f.money(order.totalAgorot), strong: true });
  blocks.push({ kind: "totals", rows: totals, notes: [o.thisDocIs(notInvoice)] });

  // ORD-04: the payment schedule, each step with its share of the total
  if (schedule.length > 0) {
    blocks.push({ kind: "heading", text: t.scheduleTitle });
    blocks.push({
      kind: "table",
      label: t.scheduleTitle,
      columns: [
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
          f.money(step.amountAgorot),
        ],
      })),
    });
  }
  // TAX-02: the bank details stored when the order got its number, while the design shows them
  const bank = design.showBankDetailsOrder ? order.bankDetails : null;
  if (bank) blocks.push({ kind: "section", title: t.bankTitle, text: bankPdfText(bank, options.locale) });
  if (order.notes) blocks.push({ kind: "section", title: t.notes, text: order.notes });

  return {
    title: p.orderFile(order.numberDisplay),
    heading: o.heading,
    color: data.color,
    logo,
    from,
    meta,
    blocks,
    closing: design.footerText,
    // PKG-06 (owner (172) ב, lead's choice for orders): a PDF made again after a service recipient's erasure says so
    footerNote: options.remadeNote ?? null,
    pageNote: order.numberDisplay ? `${p.orderFile(order.numberDisplay)} · ${notInvoice}` : standalone(notInvoice),
    ...pdfLocaleFields(options.locale),
  };
}

/**
 * Owner's answer (34) ב: the current PDF is out of date when it was made from other content than the order's present one: the
 * orders.pdf_content_changed_at its render read (files.order_content_stamp) differs from the order's (review, medium: never by
 * the time the file was made). public.order_pdf_store then makes a new version.
 */
export function orderPdfOutdated(order: Pick<Order, "pdfContentChangedAt">, file: { contentStamp: string | null } | null): boolean {
  if (!file) return false;
  const present = order.pdfContentChangedAt ?? null;
  if (present === null) return file.contentStamp !== null;
  return file.contentStamp === null || new Date(present).getTime() !== new Date(file.contentStamp).getTime();
}

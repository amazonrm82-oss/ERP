import { BrandScope } from "@/features/branding/components/brand-scope";
import { OrgLogo } from "@/features/branding/components/org-logo";
import { BundleItemsList } from "@/features/products/components/bundle-items-list";
import { customerFormat, typedDir, type CustomerFormat, type CustomerLocale } from "@/features/customer-locale/locale";
import { customerTexts, type CustomerTexts } from "@/features/customer-locale/texts";
import { BILLING_LABELS } from "@/features/products/schema";
import { BankSection } from "@/features/quotes/components/bank-section";
import { ScheduleSection } from "@/features/quotes/components/schedule-section";
import { groupSubtotals } from "@/features/quotes/totals";

import type { OrderDocumentData } from "../document-server";
import type { OrderLine } from "../queries";

// ORD-05 (SPEC-ADDITIONS 6.3): an order is an internal document, never an accounting one, and says so on its face
export const NOT_A_TAX_INVOICE = "אינו חשבונית מס";

function discountText(line: OrderLine, f: CustomerFormat): string | null {
  if (line.discountBp) return `${f.number(line.discountBp / 100)}%`;
  if (line.discountAgorot) return f.money(line.discountAgorot);
  return null;
}

function billingText(line: OrderLine, t: CustomerTexts["doc"]): string | null {
  return line.billing !== "one_time" && line.billing in BILLING_LABELS ? t.billing(line.billing as keyof typeof BILLING_LABELS) : null;
}

/**
 * ORD-05 part one: an order confirmation as its customer sees it, in the business's quote design: logo, colour, header
 * and footer, the business details and the customer's billing details, the delivery date and the shipping address.
 * Drawn from the stored amounts of the order. A table on a wide page and on paper, cards on a phone. "אינו חשבונית מס"
 * stands under the title and again by the total.
 */
export function OrderDocument({ data, headingLevel = 1, locale = "he" }: { data: OrderDocumentData; headingLevel?: 1 | 2 | 3; locale?: CustomerLocale }) {
  // HEB-07: the fixed words and formats in the customer's language (Hebrew = as before); what the business typed stays
  const texts = customerTexts(locale);
  const t = texts.doc;
  const o = texts.orderDoc;
  const f = customerFormat(locale);
  // HEB-07: what the business typed reads in its own direction on an English page (nothing added on a Hebrew page)
  const auto = typedDir(locale);
  const servedFor = (name: string | null | undefined) => (name?.trim() ? t.servedFor(name.trim()) : null);
  const Title = (["h1", "h2", "h3"] as const)[headingLevel - 1];
  const { design, business, customer, order, lines } = data;
  const sums = groupSubtotals(lines.map((line) => ({ ...line, isOptional: false, optionalSelected: false })));
  const vatWord = order.pricesIncludeVat ? t.withVat : t.beforeVat;
  const showVat = order.noVatReason === null && order.vatRateBp !== null && order.vatRateBp > 0;

  return (
    <BrandScope color={data.color}>
      <article aria-label={o.heading} className="space-y-6 rounded-lg border border-line bg-surface p-4 text-ink sm:p-8 print:border-0 print:p-0">
        <header className="flex flex-wrap items-start justify-between gap-4 border-b-2 border-accent pb-4">
          <div className="min-w-0 space-y-1">
            {data.logoUrl ? <OrgLogo url={data.logoUrl} alt={design.showBusinessDetails ? "" : business.name} className="mb-2 h-14 max-w-48" /> : null}
            {design.showBusinessDetails ? (
              <div className="space-y-0.5 text-sm">
                <p className="text-base font-semibold">
                  <bdi>{business.name}</bdi>
                </p>
                {business.taxId ? (
                  <p>
                    {t.taxId}{" "}
                    <span dir="ltr" className="tabular-nums">
                      {business.taxId}
                    </span>
                  </p>
                ) : null}
                {business.address ? <p dir={auto}>{business.address}</p> : null}
                {business.phone || business.email ? (
                  <p className="flex flex-wrap gap-x-3">
                    {business.phone ? <span dir="ltr">{business.phone}</span> : null}
                    {business.email ? <span dir="ltr">{business.email}</span> : null}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
          <div className="space-y-1 text-sm sm:text-end">
            <Title className="text-lead font-semibold text-accent-strong">{o.heading}</Title>
            <p className="font-medium">{o.notTaxInvoice}</p>
            {order.numberDisplay ? (
              <p>
                {t.number}{" "}
                <bdi dir="ltr" className="font-medium tabular-nums">
                  {order.numberDisplay}
                </bdi>
              </p>
            ) : (
              <p>{t.draftNoNumber}</p>
            )}
            <p>{t.date(f.date(order.orderDate))}</p>
            {order.deliveryDate ? <p>{o.delivery(f.date(order.deliveryDate))}</p> : null}
          </div>
        </header>

        {design.headerText ? <p dir={auto} className="text-md whitespace-pre-line">{design.headerText}</p> : null}

        <section aria-label={o.details} className="grid gap-4 sm:grid-cols-2">
          <div className="min-w-0 space-y-0.5 text-sm">
            <p className="text-ink-soft">{t.to}</p>
            {customer ? (
              <>
                <p className="text-base font-semibold">
                  <bdi>{customer.name}</bdi>
                </p>
                {customer.attention ? (
                  <p>
                    {t.attention} <bdi>{customer.attention}</bdi>
                  </p>
                ) : null}
                {customer.taxId ? (
                  <p>
                    {t.customerId}{" "}
                    <span dir="ltr" className="tabular-nums">
                      {customer.taxId}
                    </span>
                  </p>
                ) : null}
                {customer.address ? <p dir={auto}>{customer.address}</p> : null}
                {customer.email ? (
                  <p dir="ltr" className="text-start">
                    {customer.email}
                  </p>
                ) : null}
              </>
            ) : (
              <p>—</p>
            )}
          </div>
          {order.shippingAddress ? (
            <div className="min-w-0 space-y-0.5 text-sm">
              <p className="text-ink-soft">{o.shipping}</p>
              <p dir={auto} className="whitespace-pre-line">{order.shippingAddress}</p>
            </div>
          ) : null}
        </section>

        {lines.length === 0 ? (
          <p className="text-md text-ink-soft">{o.noLines}</p>
        ) : (
          <>
            <table className="hidden w-full border-collapse text-sm sm:table">
              <caption className="sr-only">{o.caption(vatWord)}</caption>
              <thead>
                <tr className="border-b-2 border-line-strong">
                  <th scope="col" className="py-2 text-start font-semibold">
                    {t.description}
                  </th>
                  <th scope="col" className="px-2 py-2 text-end font-semibold">
                    {t.quantity}
                  </th>
                  <th scope="col" className="px-2 py-2 text-end font-semibold">
                    {t.unitPrice}
                  </th>
                  <th scope="col" className="px-2 py-2 text-end font-semibold">
                    {t.discount}
                  </th>
                  <th scope="col" className="py-2 text-end font-semibold">
                    {t.amount}
                  </th>
                </tr>
              </thead>
              <tbody>
                {lines.map((line) =>
                  line.kind === "group" ? (
                    <tr key={line.id} className="border-b border-line-strong">
                      <th scope="rowgroup" colSpan={4} className="pt-4 pb-1 text-start font-semibold text-accent-strong">
                        <bdi>{line.name}</bdi>
                      </th>
                      <td className="pt-4 pb-1 text-end tabular-nums text-ink-soft">{f.money(sums.get(line.id) ?? 0)}</td>
                    </tr>
                  ) : (
                    <tr key={line.id} className="border-b border-line align-top">
                      <td className="py-2">
                        <p className="font-medium">
                          <bdi>{line.name}</bdi>
                        </p>
                        {line.description ? <p dir={auto} className="whitespace-pre-line text-ink-soft">{line.description}</p> : null}
                        {servedFor(line.recipientName) ? (
                          <p className="text-ink-soft">
                            <bdi>{servedFor(line.recipientName)}</bdi>
                          </p>
                        ) : null}
                        {billingText(line, t) ? <p className="text-ink-soft">{billingText(line, t)}</p> : null}
                        {line.bundleDisplay === "itemised" ? <BundleItemsList parts={line.bundleParts} lineQuantity={line.quantity} label={t.bundleParts} formatQuantity={f.number} /> : null}
                      </td>
                      <td className="px-2 py-2 text-end tabular-nums">
                        {f.number(line.quantity)}
                        {line.unitName ? ` ${line.unitName}` : ""}
                      </td>
                      <td className="px-2 py-2 text-end tabular-nums">{f.money(line.unitPriceAgorot)}</td>
                      <td className="px-2 py-2 text-end tabular-nums">{discountText(line, f) ?? ""}</td>
                      <td className="py-2 text-end font-medium tabular-nums">{f.money(line.totalAgorot)}</td>
                    </tr>
                  ),
                )}
              </tbody>
            </table>

            <ol aria-label={o.linesAria} className="space-y-2 sm:hidden">
              {lines.map((line) =>
                line.kind === "group" ? (
                  <li key={line.id} className="flex justify-between gap-2 border-b border-line-strong pt-3 pb-1 font-semibold text-accent-strong">
                    <bdi>{line.name}</bdi>
                    <span className="tabular-nums text-ink-soft">{f.money(sums.get(line.id) ?? 0)}</span>
                  </li>
                ) : (
                  <li key={line.id} className="rounded-md border border-line p-3 text-sm">
                    <div className="flex justify-between gap-2">
                      <p className="min-w-0 font-medium break-words">
                        <bdi>{line.name}</bdi>
                      </p>
                      <span className="shrink-0 font-medium tabular-nums">{f.money(line.totalAgorot)}</span>
                    </div>
                    {line.description ? <p dir={auto} className="whitespace-pre-line text-ink-soft">{line.description}</p> : null}
                    {servedFor(line.recipientName) ? (
                      <p className="text-ink-soft">
                        <bdi>{servedFor(line.recipientName)}</bdi>
                      </p>
                    ) : null}
                    <p className="text-ink-soft">
                      {f.number(line.quantity)}
                      {line.unitName ? ` ${line.unitName}` : ""} × {f.money(line.unitPriceAgorot)}
                      {discountText(line, f) ? t.discountInline(discountText(line, f) ?? "") : ""}
                      {billingText(line, t) ? `, ${billingText(line, t)}` : ""}
                    </p>
                    {line.bundleDisplay === "itemised" ? <BundleItemsList parts={line.bundleParts} lineQuantity={line.quantity} label={t.bundleParts} formatQuantity={f.number} /> : null}
                  </li>
                ),
              )}
            </ol>
          </>
        )}

        <section aria-label={t.summary} className="flex justify-end" data-print-keep="">
          <dl className="w-full space-y-1 text-md sm:w-80">
            <div className="flex justify-between gap-3">
              <dt>{t.linesSum(vatWord)}</dt>
              <dd className="tabular-nums">{f.money(order.subtotalAgorot)}</dd>
            </div>
            {order.discountTotalAgorot > 0 ? (
              <div className="flex justify-between gap-3">
                <dt>{t.discount}</dt>
                <dd className="tabular-nums">−{f.money(order.discountTotalAgorot)}</dd>
              </div>
            ) : null}
            <div className="flex justify-between gap-3">
              <dt>{t.beforeVatLabel}</dt>
              <dd className="tabular-nums">{f.money(order.netTotalAgorot)}</dd>
            </div>
            {showVat ? (
              <div className="flex justify-between gap-3">
                <dt>
                  {t.vat} {f.rate(order.vatRateBp ?? 0)}
                </dt>
                <dd className="tabular-nums">{f.money(order.vatAgorot)}</dd>
              </div>
            ) : null}
            <div className="flex justify-between gap-3 border-t-2 border-accent pt-1 font-semibold">
              <dt>{o.total}</dt>
              <dd className="tabular-nums">{f.money(order.totalAgorot)}</dd>
            </div>
            <p className="text-sm text-ink-soft">{o.thisDocIs(o.notTaxInvoice)}</p>
          </dl>
        </section>

        {/* ORD-04: the payment schedule, each step with its share of the total */}
        <ScheduleSection rows={data.schedule} id="order-schedule" locale={locale} />

        {/* TAX-02: the bank details stored when the order got its number, while the design shows them */}
        <BankSection bank={design.showBankDetailsOrder ? data.order.bankDetails : null} id="order-bank" locale={locale} />

        {order.notes ? (
          <section aria-label={t.notes} className="space-y-1" data-print-keep="">
            <h2 className="text-sm font-semibold">{t.notes}</h2>
            <p dir={auto} className="text-sm whitespace-pre-line">{order.notes}</p>
          </section>
        ) : null}

        {design.footerText ? <footer dir={auto} className="border-t border-line pt-3 text-sm whitespace-pre-line text-ink-soft">{design.footerText}</footer> : null}
      </article>
    </BrandScope>
  );
}

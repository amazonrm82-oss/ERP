import { BrandScope } from "@/features/branding/components/brand-scope";
import { OrgLogo } from "@/features/branding/components/org-logo";
import { BundleItemsList } from "@/features/products/components/bundle-items-list";
import { customerFormat, typedDir, type CustomerFormat, type CustomerLocale } from "@/features/customer-locale/locale";
import { customerTexts, type CustomerTexts } from "@/features/customer-locale/texts";

import type { QuoteDocumentData } from "../design-server";
import type { QuoteLine } from "../queries";
import { BankSection } from "./bank-section";
import { ScheduleSection } from "./schedule-section";
import { groupSubtotals, isCounted } from "../totals";
import { alternativeTotals, lineAlternativeName, quoteAlternatives } from "../alternatives";

function discountText(line: QuoteLine, f: CustomerFormat): string | null {
  if (line.discountBp) return `${f.number(line.discountBp / 100)}%`;
  if (line.discountAgorot) return f.money(line.discountAgorot);
  return null;
}

function optionalNote(line: QuoteLine, t: CustomerTexts["quoteDoc"], names?: string[] | null): string | null {
  // QUO-21: a line of an alternative says which one
  const alternative = lineAlternativeName(line, names);
  if (alternative) return t.alternative(alternative);
  if (!line.isOptional) return null;
  return line.optionalSelected ? t.optionalIn : t.optionalOut;
}

/**
 * QUO-05: a quote as its customer sees it, in the business's design: logo, colour, header and footer,
 * the business details (TAX-02) and the customer's billing details (CON-08). Drawn from the stored
 * amounts of the quote, never worked out again here. A table on a wide page and on paper, cards on a
 * phone. The same piece will be the source of the PDF (QUO-06) and of the customer page (QUO-08).
 */
export function QuoteDocument({ data, headingLevel = 1, locale = "he" }: { data: QuoteDocumentData; headingLevel?: 1 | 2 | 3; locale?: CustomerLocale }) {
  // HEB-07: the fixed words and formats in the customer's language (Hebrew = as before); what the business typed stays
  const texts = customerTexts(locale);
  const t = texts.doc;
  const q = texts.quoteDoc;
  const f = customerFormat(locale);
  // HEB-07: what the business typed reads in its own direction on an English page (nothing added on a Hebrew page)
  const auto = typedDir(locale);
  const servedFor = (name: string | null | undefined) => (name?.trim() ? t.servedFor(name.trim()) : null);
  // FXA-09: one main heading per page; a page that has its own main heading shows the quote's title a level lower
  const Title = (["h1", "h2", "h3"] as const)[headingLevel - 1];
  const { design, business, customer, quote, lines } = data;
  const schedule = data.schedule ?? [];
  const sums = groupSubtotals(lines);
  const vatWord = quote.pricesIncludeVat ? t.withVat : t.beforeVat;
  const showVat = quote.noVatReason === null && quote.vatRateBp !== null && quote.vatRateBp > 0;
  // QUO-21: the alternatives and the total of each (the summary below is the one chosen; before that, owner (927) ב, it leaves
  // the alternatives out)
  const alternatives = quoteAlternatives(quote.alternativeNames, lines);
  const altTotals = alternativeTotals(quote, lines, alternatives, lines.filter((line) => line.kind === "item" && line.isOptional && !line.alternative && line.optionalSelected).map((line) => line.id));
  const optionalOut = lines.some((line) => line.kind === "item" && line.isOptional && !line.alternative && !line.optionalSelected);

  return (
    <BrandScope color={data.color}>
      <article aria-label={q.aria(quote.title)} className="space-y-6 rounded-lg border border-line bg-surface p-4 text-ink sm:p-8 print:border-0 print:p-0">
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
                {business.address ? <p>{business.address}</p> : null}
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
            <p className="text-lead font-semibold text-accent-strong">{q.heading}</p>
            {quote.status === "draft" ? (
              <p>{t.draftNoNumber}</p>
            ) : quote.numberDisplay ? (
              <p>
                {t.number}{" "}
                <bdi dir="ltr" className="font-medium tabular-nums">
                  {quote.numberDisplay}
                </bdi>
              </p>
            ) : null}
            <p>{t.date(f.date(quote.quoteDate))}</p>
            {quote.validUntil ? <p>{q.validUntil(f.date(quote.validUntil))}</p> : null}
          </div>
        </header>

        {design.headerText ? <p dir={auto} className="text-md whitespace-pre-line">{design.headerText}</p> : null}

        <section aria-label={q.details} className="flex flex-wrap justify-between gap-4">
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
                {customer.email ? <p dir="ltr" className="text-start">{customer.email}</p> : null}
              </>
            ) : (
              <p>—</p>
            )}
          </div>
          <Title className="text-lead font-semibold break-words sm:max-w-[60%] sm:text-end">
            <bdi>{quote.title}</bdi>
          </Title>
        </section>

        {lines.length === 0 ? (
          <p className="text-md text-ink-soft">{q.noLines}</p>
        ) : (
          <>
            {/* a wide page and paper: a table whose header repeats on every printed page */}
            <table className="hidden w-full border-collapse text-sm sm:table">
              <caption className="sr-only">{q.caption(vatWord)}</caption>
              <thead>
                <tr className="border-b-2 border-line-strong text-start">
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
                        {optionalNote(line, q, quote.alternativeNames) || line.billing !== "one_time" ? (
                          <p className="text-ink-soft">{[optionalNote(line, q, quote.alternativeNames), line.billing !== "one_time" ? t.billing(line.billing) : null].filter(Boolean).join(", ")}</p>
                        ) : null}
                        {line.bundleDisplay === "itemised" ? <BundleItemsList parts={line.bundleParts} lineQuantity={line.quantity} label={t.bundleParts} formatQuantity={f.number} /> : null}
                      </td>
                      <td className="px-2 py-2 text-end tabular-nums">
                        {f.number(line.quantity)}
                        {line.unitName ? ` ${line.unitName}` : ""}
                      </td>
                      <td className="px-2 py-2 text-end tabular-nums">{f.money(line.unitPriceAgorot)}</td>
                      <td className="px-2 py-2 text-end tabular-nums">{discountText(line, f) ?? ""}</td>
                      <td className={`py-2 text-end font-medium tabular-nums ${isCounted(line) ? "" : "text-ink-soft"}`}>{f.money(line.totalAgorot)}</td>
                    </tr>
                  ),
                )}
              </tbody>
            </table>

            {/* a phone: one card per line */}
            <ol aria-label={q.linesAria} className="space-y-2 sm:hidden">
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
                      <span className={`shrink-0 font-medium tabular-nums ${isCounted(line) ? "" : "text-ink-soft"}`}>{f.money(line.totalAgorot)}</span>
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
                      {optionalNote(line, q, quote.alternativeNames) ? `, ${optionalNote(line, q, quote.alternativeNames)}` : ""}
                      {line.billing !== "one_time" ? `, ${t.billing(line.billing)}` : ""}
                    </p>
                    {line.bundleDisplay === "itemised" ? <BundleItemsList parts={line.bundleParts} lineQuantity={line.quantity} label={t.bundleParts} formatQuantity={f.number} /> : null}
                  </li>
                ),
              )}
            </ol>
          </>
        )}

        {alternatives.length > 0 ? (
          <section aria-label={q.alternativesTitle} className="space-y-1 text-sm" data-print-keep="">
            <p className="font-semibold">{q.alternativesTitle}</p>
            <ul className="space-y-1">
              {alternatives.map((alternative) => (
                <li key={alternative.key} className="flex justify-between gap-3">
                  <bdi>{alternative.name}</bdi>
                  <span className="tabular-nums">{altTotals.get(alternative.key) == null ? "—" : f.money(altTotals.get(alternative.key) ?? 0)}</span>
                </li>
              ))}
            </ul>
            {quote.status === "accepted" ? null : <p className="text-ink-soft">{q.alternativesNote}</p>}
          </section>
        ) : null}
        <section aria-label={t.summary} className="flex justify-end" data-print-keep="">
          <dl className="w-full space-y-1 text-md sm:w-80">
            <div className="flex justify-between gap-3">
              <dt>{t.linesSum(vatWord)}</dt>
              <dd className="tabular-nums">{f.money(quote.subtotalAgorot)}</dd>
            </div>
            {quote.discountTotalAgorot > 0 ? (
              <div className="flex justify-between gap-3">
                <dt>{t.discount}</dt>
                <dd className="tabular-nums">−{f.money(quote.discountTotalAgorot)}</dd>
              </div>
            ) : null}
            <div className="flex justify-between gap-3">
              <dt>{t.beforeVatLabel}</dt>
              <dd className="tabular-nums">{f.money(quote.netTotalAgorot)}</dd>
            </div>
            {showVat ? (
              <div className="flex justify-between gap-3">
                <dt>
                  {t.vat} {f.rate(quote.vatRateBp ?? 0)}
                </dt>
                <dd className="tabular-nums">{f.money(quote.vatAgorot)}</dd>
              </div>
            ) : null}
            <div className="flex justify-between gap-3 border-t-2 border-accent pt-1 font-semibold">
              <dt>{q.totalToPay}</dt>
              <dd className="tabular-nums">{f.money(quote.totalAgorot)}</dd>
            </div>
            {quote.noVatReason ? <p className="text-sm text-ink-soft">{q.noVat(quote.noVatReason, quote.noVatNote)}</p> : null}
            {optionalOut ? <p className="text-sm text-ink-soft">{q.optionalOutNote}</p> : null}
          </dl>
        </section>

        {/* GAP-09: the payment schedule, each step with its share of the total */}
        <ScheduleSection
          rows={schedule}
          id="quote-schedule"
          locale={locale}
          amountsNote={alternatives.length > 0 && quote.status !== "accepted" ? q.scheduleAlternativesNote : null}
        />

        {/* TAX-02: the bank details stored when the quote was sent, while the design shows them */}
        <BankSection bank={design.showBankDetailsQuote ? quote.bankDetails : null} id="quote-bank" locale={locale} />

        {quote.notes ? (
          <section aria-label={t.notes} className="space-y-1" data-print-keep="">
            <h2 className="text-sm font-semibold">{t.notes}</h2>
            <p dir={auto} className="text-sm whitespace-pre-line">{quote.notes}</p>
          </section>
        ) : null}
        {quote.terms ? (
          <section aria-label={t.terms} className="space-y-1">
            <h2 className="text-sm font-semibold">{t.terms}</h2>
            <p dir={auto} className="text-sm whitespace-pre-line">{quote.terms}</p>
          </section>
        ) : null}

        {design.footerText ? (
          <footer dir={auto} className="border-t border-line pt-3 text-sm whitespace-pre-line text-ink-soft">{design.footerText}</footer>
        ) : null}
      </article>
    </BrandScope>
  );
}

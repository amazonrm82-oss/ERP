import "@/features/print/print.css";

import type { Metadata } from "next";
import { headers } from "next/headers";
import { cache } from "react";

import { buttonClasses } from "@/components/ui/button";
import { BrandScope } from "@/features/branding/components/brand-scope";
import { LocaleRoot } from "@/features/customer-locale/components/locale-root";
import { customerFormat, resolveCustomerLocale } from "@/features/customer-locale/locale";
import { LanguageSwitch } from "@/features/customer-locale/components/language-switch";
import { customerTexts } from "@/features/customer-locale/texts";
import { PublicBrandHeader, PublicPageFooter } from "@/features/branding/components/public-page";
import { PayButton } from "@/features/payment-links/components/pay-button";
import { logoPublicUrl } from "@/features/branding/logo";
import { PrintButton } from "@/features/print/components/print-button";
import { QuoteAnswerArea } from "@/features/quotes/components/quote-answer-area";
import { LocalePrivacyNotice } from "@/features/customer-locale/components/privacy-notice";
import { QuoteQuestionForm } from "@/features/quotes/components/quote-question-form";
import { QuoteDocument } from "@/features/quotes/components/quote-document";
import { publicQuotePdfPath } from "@/features/quotes/public";
import { getPublicQuote, getPublicQuoteFingerprint, getPublicQuotePdfAsSent } from "@/features/quotes/public-server";
import { clientIp } from "@/lib/keyed-ip-hash";
import { BotPreviewPage } from "@/features/link-preview/components/bot-preview-page";
import { botPreviewMetadata } from "@/features/link-preview/bot-preview";
import { isPreviewBotRequest, loadBotPreview } from "@/features/link-preview/bot-request";
import { businessPreview, genericPreview, PREVIEW_TEXTS, previewTexts } from "@/lib/link-preview";
import { guardPublicPage } from "@/lib/public-sender-server";

type Props = { params: Promise<{ token: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

// WAB-05: the link's preview and the page share ONE read per request (quote_public counts a view and its first view tells
// the quote's owner), so both go through this cache() of React's request scope
// OPS-02 (owner (40) ב, (42) ד): the shared per-sender limit of the secret-link pages first (a sender over 120 "not found"
// answers in 10 minutes reads nothing), and a "not found" answer counts as one miss; once per request (this cache())
const loadQuote = cache(async (token: string) =>
  guardPublicPage(async () => getPublicQuote(token, clientIp(await headers()))),
);

/**
 * WAB-05: the preview a messaging app draws for the link: "הצעת מחיר מאת <business>" and the logo, nothing about the
 * customer or the prices. QUO-14: the page is not for search engines; and its secret address never leaves in a Referer header.
 */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  // WAB-05 follow-up (owner, 27 October 2026): a listed preview bot gets the business's display name and logo only; the page's
  // own read (which counts a view) never runs for it
  if (await isPreviewBotRequest()) return botPreviewMetadata("quote", await loadBotPreview("quote", (await params).token));
  const page = await loadQuote((await params).token);
  if (typeof page === "string") return { ...genericPreview(PREVIEW_TEXTS.quote.what, PREVIEW_TEXTS.quote.description), referrer: "no-referrer" };
  // HEB-07 (backlog 17): in the language the page answers for its customer (English only for one who prefers it)
  const locale = page.locale === "en" ? "en" : "he";
  const t = previewTexts("quote", locale);
  const business = "statusPage" in page ? page.business : page.business.name;
  return businessPreview({ ...t, business, logoUrl: logoPublicUrl(page.logoPath) }, { referrer: "no-referrer", locale });
}

// HEB-07: the page's fixed words in the customer's language (?lang=he|en, else the quote's customer; Hebrew by default)
const messages = (t: ReturnType<typeof customerTexts>) => ({
  "not-found": t.quotePage.notFound,
  "rate-limited": t.common.rateLimited,
  "not-configured": t.quotePage.notConfigured,
});

/**
 * QUO-08 (viewing): a sent quote as its customer sees it, through its secret link. No sign-in and no cookies; only
 * what the quote's own document shows (QUO-05), in the business's design and colour. QUO-09: below it the customer
 * accepts and signs, or declines; once answered the page says so. QUO-08: the customer ticks optional lines before
 * accepting, and may send a question to the rep.
 */
export default async function PublicQuotePage({ params, searchParams }: Props) {
  const { token } = await params;
  const query = await searchParams;
  const lang = query.lang;
  // WAB-05 follow-up: a listed preview bot gets one line, and nothing of the page is read or counted
  if (await isPreviewBotRequest()) return <BotPreviewPage kind="quote" state={await loadBotPreview("quote", token)} />;
  const page = await loadQuote(token);
  const locale = resolveCustomerLocale({ override: lang, answered: typeof page === "string" ? null : page.locale });
  const tx = customerTexts(locale);
  const q = tx.quotePage;
  const f = customerFormat(locale);
  const contact = (business: string, phone: string | null) => (
    <p className="text-sm text-ink">
      {tx.common.contactPrefix}
      <bdi>{business}</bdi>
      {phone ? (
        <>
          {" "}
          {tx.common.byPhone}{" "}
          <a href={`tel:${phone.replace(/[^\d+]/g, "")}`} dir="ltr" className="font-medium text-accent-strong underline-offset-4 hover:underline">
            {phone}
          </a>
        </>
      ) : null}
      .
    </p>
  );

  if (typeof page === "string") {
    return (
      <LocaleRoot locale={locale}>
        <main className="mx-auto min-h-dvh w-full max-w-md px-5 py-10 sm:py-16">
          <p role="alert" className="rounded-md bg-danger-soft px-3 py-2.5 text-sm text-danger">
            {messages(tx)[page]}
          </p>
          <PublicPageFooter builtWith={false} locale={locale} />
        </main>
      </LocaleRoot>
    );
  }

  // owner, 19 October 2026: the newest sent version is not open (accepted, declined, cancelled, expired): its state only, no
  // prices, lines or signing
  if ("statusPage" in page) {
    return (
      // DSN-17: the family header and the business's colour, as on the full page
      <BrandScope color={page.color}>
        <LocaleRoot locale={locale}>
          <main className="mx-auto min-h-dvh w-full max-w-md space-y-4 px-5 py-10 sm:py-16">
            {/* owner (673) ב: the visitor may switch the page between Hebrew and English (the address only) */}
            <LanguageSwitch locale={locale} path={`/f/quote/${encodeURIComponent(token)}`} query={query} />
            <PublicBrandHeader logoUrl={logoPublicUrl(page.logoPath)} business={page.business} title={<bdi>{page.title}</bdi>} subtitle={<bdi>{page.business}</bdi>} locale={locale} />
            {page.replaced ? (
              <p className="text-sm text-ink-soft">
                {q.newVersionOf}
                {page.replaced.number ? (
                  <>
                    {" "}
                    <span dir="ltr" className="tabular-nums">
                      {page.replaced.number}
                    </span>
                  </>
                ) : null}
                .
              </p>
            ) : null}
            <p role="status" className="rounded-md bg-warning-soft px-3 py-2.5 text-sm text-warning">
              {page.number ? (
                <>
                  {q.quoteWord}{" "}
                  <span dir="ltr" className="tabular-nums">
                    {page.number}
                  </span>
                  :{" "}
                </>
              ) : null}
              {q.status[page.state]}
              {page.state === "expired" && page.validUntil ? q.wasValidUntil(f.date(page.validUntil)) : null}
            </p>
            {page.draftVersion ? (
              <p role="status" className="rounded-md bg-accent-soft px-3 py-2.5 text-sm text-accent-strong">
                {q.draftVersion}
              </p>
            ) : null}
            {contact(page.business, page.phone)}
            <PublicPageFooter builtWith={false} locale={locale} />
          </main>
        </LocaleRoot>
      </BrandScope>
    );
  }

  // QUO-09: the fingerprint of the version drawn, for an open quote only
  const fingerprint =
    page.quote.status === "sent" || page.quote.status === "viewed" ? await getPublicQuoteFingerprint(token, page.quote.numberDisplay) : null;
  // QUO-08 (interim): the stored PDF shows the quote as sent; say so when the customer's choice changed it
  const pdfAsSent = page.quote.status === "accepted" && page.hasPdf ? await getPublicQuotePdfAsSent(token, page.quote.numberDisplay) : false;

  return (
    // DSN-17: the whole page in the business's colour (the answer area and the question form too, not only the document)
    <BrandScope color={page.color}>
      <LocaleRoot locale={locale}>
        <main className="mx-auto min-h-dvh w-full max-w-4xl space-y-4 px-4 py-6 sm:px-6 sm:py-10">
          {/* owner (673) ב: the visitor may switch the page between Hebrew and English (the address only) */}
          <LanguageSwitch locale={locale} path={`/f/quote/${encodeURIComponent(token)}`} query={query} />
          {/* data-print-page: print.css leaves only the document on paper */}
          {/* QUO-12: the link was made for an earlier version; this page now shows the newer one */}
          {page.replaced ? (
            <p role="status" className="rounded-md bg-accent-soft px-3 py-2.5 text-sm text-accent-strong print:hidden">
              {q.replacedLead}
              {page.replaced.number ? (
                <>
                  {" "}
                  {q.replacedQuote}{" "}
                  <span dir="ltr" className="tabular-nums">
                    {page.replaced.number}
                  </span>{" "}
                  {q.replacedTail}
                </>
              ) : null}
            </p>
          ) : null}
          {/* QUO-12 (owner, 19 October 2026): a newer version is being prepared; this one is still the one on offer */}
          {page.draftVersion ? (
            <p role="status" className="rounded-md bg-accent-soft px-3 py-2.5 text-sm text-accent-strong print:hidden">
              {q.draftVersion}
            </p>
          ) : null}
          {/* owner, 19 October 2026: an accepted quote is shown in full, with the day it was accepted and no way to decide */}
          {page.quote.status === "accepted" ? (
            <p role="status" className="rounded-md bg-success-soft px-3 py-2.5 text-sm text-success">
              {page.acceptedOn ? q.acceptedOn(f.date(page.acceptedOn)) : q.accepted}
            </p>
          ) : null}
          {/* GAP-10: this quote adds work to a quote the customer already accepted */}
          {page.addendumOf ? (
            <p className="rounded-md border border-line bg-surface px-3 py-2.5 text-sm text-ink">
              {q.addendumOf}
              {page.addendumOf.number ? (
                <>
                  {" "}
                  <span dir="ltr" className="tabular-nums">
                    {page.addendumOf.number}
                  </span>
                </>
              ) : null}
              {q.addendumTail}
            </p>
          ) : null}
          <div data-print-page="" className="flex flex-wrap justify-end gap-2 print:hidden">
            {/* LNK-06: the provider's payment page, only when the business made a payment link for this quote */}
            {page.payUrl ? <PayButton url={page.payUrl} locale={locale} /> : null}
            {/* QUO-06 follow-up: the PDF the business kept for this version, only when one exists */}
            {page.hasPdf ? (
              <a href={publicQuotePdfPath(token)} rel="nofollow noreferrer" className={buttonClasses("secondary", "sm")}>
                {pdfAsSent ? q.pdfAsSent : tx.common.downloadPdf}
              </a>
            ) : null}
            <PrintButton label={page.hasPdf ? tx.common.print : tx.common.printOrSave} />
          </div>
          <QuoteDocument
            data={{
              design: page.design,
              color: page.color,
              logoUrl: logoPublicUrl(page.logoPath),
              business: page.business,
              customer: page.customer,
              quote: page.quote,
              lines: page.lines,
              schedule: page.schedule,
            }}
            locale={locale}
          />
          {/* GAP-10: the addenda the customer accepted on top of this quote */}
          {page.addenda.length > 0 ? (
            <section aria-labelledby="quote-addenda" className="rounded-lg border border-line bg-surface p-4 print:hidden sm:p-6">
              <h2 id="quote-addenda" className="mb-2 text-base font-semibold text-ink">
                {q.addenda}
              </h2>
              <ul className="divide-y divide-line text-sm">
                {page.addenda.map((a) => (
                  <li key={a.key} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2">
                    <span>
                      {a.number ? (
                        <span dir="ltr" className="tabular-nums">
                          {a.number}
                        </span>
                      ) : null}{" "}
                      <bdi>{a.title}</bdi>
                    </span>
                    <span className="tabular-nums text-ink">{f.money(a.totalAgorot)}</span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {/* QUO-09: an open quote takes one answer, bound to the version shown (its fingerprint) */}
          {/* QUO-08: the optional lines the customer ticks go with the acceptance, with the total shown for them */}
          {fingerprint ? (
            <QuoteAnswerArea token={token} fingerprint={fingerprint} quote={page.quote} lines={page.lines} locale={locale} />
          ) : page.quote.status === "rejected" ? (
            <p role="status" className="rounded-md border border-line bg-surface px-3 py-2.5 text-sm text-ink-soft print:hidden">
              {q.rejected}
            </p>
          ) : null}
          {/* QUO-08: a question to the rep, while the quote is shown in full (open or accepted) */}
          {page.quote.status === "sent" || page.quote.status === "viewed" || page.quote.status === "accepted" ? <QuoteQuestionForm token={token} locale={locale} /> : null}
          {/* LEGAL-2 (4): the privacy notice (section 11) under the answer and question forms (a name, an ID, a question); the
              contact only as the quote's design shows it */}
          {fingerprint || page.quote.status === "sent" || page.quote.status === "viewed" || page.quote.status === "accepted" ? (
            <>
              <LocalePrivacyNotice locale={locale} contact={{ business: page.business.name, email: page.design.showBusinessDetails ? page.business.email : null, phone: page.design.showBusinessDetails ? page.business.phone : null }} className="text-sm leading-relaxed text-ink-soft print:hidden" />
            </>
          ) : null}
          <PublicPageFooter builtWith={page.builtWith} className="print:hidden" locale={locale} />
        </main>
      </LocaleRoot>
    </BrandScope>
  );
}

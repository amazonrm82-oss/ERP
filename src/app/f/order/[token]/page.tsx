import "@/features/print/print.css";

import { PublicDeliveries } from "@/features/order-deliveries/components/public-deliveries";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { cache } from "react";

import { BrandScope } from "@/features/branding/components/brand-scope";
import { LocaleRoot } from "@/features/customer-locale/components/locale-root";
import { customerFormat, resolveCustomerLocale } from "@/features/customer-locale/locale";
import { LanguageSwitch } from "@/features/customer-locale/components/language-switch";
import { customerTexts } from "@/features/customer-locale/texts";
import { PublicBrandHeader, PublicPageFooter } from "@/features/branding/components/public-page";
import { logoPublicUrl } from "@/features/branding/logo";
import { OrderDocument } from "@/features/orders/components/order-document";
import { publicOrderPdfPath } from "@/features/orders/public";
import { PayButton } from "@/features/payment-links/components/pay-button";
import { getPublicOrder } from "@/features/orders/public-server";
import { PrintButton } from "@/features/print/components/print-button";
import { buttonClasses } from "@/components/ui/button";
import { QuoteDecisionPanel } from "@/features/quotes/components/quote-decision-panel";
import { LocalePrivacyNotice } from "@/features/customer-locale/components/privacy-notice";
import { clientIp } from "@/lib/keyed-ip-hash";
import { BotPreviewPage } from "@/features/link-preview/components/bot-preview-page";
import { botPreviewMetadata } from "@/features/link-preview/bot-preview";
import { isPreviewBotRequest, loadBotPreview } from "@/features/link-preview/bot-request";
import { businessPreview, genericPreview, PREVIEW_TEXTS, previewTexts } from "@/lib/link-preview";
import { guardPublicPage } from "@/lib/public-sender-server";

type Props = { params: Promise<{ token: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

// WAB-05: the link's preview and the page share ONE read per request (order_public counts a view per link and sender)
// OPS-02 (owner (40) ב, (42) ד): the shared per-sender limit of the secret-link pages first (a sender over 120 "not found"
// answers in 10 minutes reads nothing), and a "not found" answer counts as one miss; once per request (this cache())
const loadOrder = cache(async (token: string) =>
  guardPublicPage(async () => getPublicOrder(token, clientIp(await headers()))),
);

/**
 * WAB-05: the link's preview: "אישור הזמנה מאת <business>" and the logo, nothing about the customer or the prices. As the
 * quote page (QUO-14): not for search engines, and the secret address never leaves in a Referer header.
 */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  // WAB-05 follow-up (owner, 27 October 2026): a listed preview bot gets the business's display name and logo only; the page's
  // own read (which counts a view) never runs for it
  if (await isPreviewBotRequest()) return botPreviewMetadata("order", await loadBotPreview("order", (await params).token));
  const page = await loadOrder((await params).token);
  if (typeof page === "string") return { ...genericPreview(PREVIEW_TEXTS.order.what, PREVIEW_TEXTS.order.description), referrer: "no-referrer" };
  // HEB-07 (backlog 17): in the language the page answers for its customer (English only for one who prefers it)
  const locale = page.locale === "en" ? "en" : "he";
  const t = previewTexts("order", locale);
  const business = "statusPage" in page ? page.business : page.business.name;
  return businessPreview({ ...t, business, logoUrl: logoPublicUrl(page.logoPath) }, { referrer: "no-referrer", locale });
}

// HEB-07: the page's fixed words in the customer's language (?lang=he|en, else the order's customer; Hebrew by default)
const messages = (t: ReturnType<typeof customerTexts>) => ({
  "not-found": t.orderPage.notFound,
  "rate-limited": t.common.rateLimited,
  "not-configured": t.orderPage.notConfigured,
});

/**
 * ORD-05: a numbered order as its customer sees it, through its secret link. No sign-in and no cookies; only what the order
 * confirmation shows (ORD-05 part one), in the business's design. A new order waits for the customer's answer: approve and
 * sign, or decline (as QUO-09). A cancelled order shows only its state; every other numbered order shows its state above it.
 */
export default async function PublicOrderPage({ params, searchParams }: Props) {
  const { token } = await params;
  const query = await searchParams;
  const lang = query.lang;
  // WAB-05 follow-up: a listed preview bot gets one line, and nothing of the page is read or counted
  if (await isPreviewBotRequest()) return <BotPreviewPage kind="order" state={await loadBotPreview("order", token)} />;
  const page = await loadOrder(token);
  const locale = resolveCustomerLocale({ override: lang, answered: typeof page === "string" ? null : page.locale });
  const tx = customerTexts(locale);
  const o = tx.orderPage;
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

  if ("statusPage" in page) {
    return (
      // DSN-17: the family header and the business's colour, as on the full page
      <BrandScope color={page.color}>
        <LocaleRoot locale={locale}>
          <main className="mx-auto min-h-dvh w-full max-w-md space-y-4 px-5 py-10 sm:py-16">
            {/* owner (673) ב: the visitor may switch the page between Hebrew and English (the address only) */}
            <LanguageSwitch locale={locale} path={`/f/order/${encodeURIComponent(token)}`} query={query} />
            <PublicBrandHeader logoUrl={logoPublicUrl(page.logoPath)} business={page.business} title={tx.orderDoc.heading} subtitle={<bdi>{page.business}</bdi>} locale={locale} />
            <p role="status" className="rounded-md bg-warning-soft px-3 py-2.5 text-sm text-warning">
              {page.number ? (
                <>
                  {o.orderWord}{" "}
                  <span dir="ltr" className="tabular-nums">
                    {page.number}
                  </span>
                  :{" "}
                </>
              ) : null}
              {o.cancelled}
            </p>
            {contact(page.business, page.phone)}
            <PublicPageFooter builtWith={false} locale={locale} />
          </main>
        </LocaleRoot>
      </BrandScope>
    );
  }

  return (
    // DSN-17: the whole page in the business's colour (the answer panel too, not only the document)
    <BrandScope color={page.color}>
      <LocaleRoot locale={locale}>
        <main className="mx-auto min-h-dvh w-full max-w-4xl space-y-4 px-4 py-6 sm:px-6 sm:py-10">
          {/* owner (673) ב: the visitor may switch the page between Hebrew and English (the address only) */}
          <LanguageSwitch locale={locale} path={`/f/order/${encodeURIComponent(token)}`} query={query} />
          {page.decision ? (
            <p role="status" className={`rounded-md px-3 py-2.5 text-sm print:hidden ${page.decision.decision === "accepted" ? "bg-success-soft text-success" : "bg-warning-soft text-warning"}`}>
              {page.decision.decision === "accepted" ? o.accepted : o.rejected}
              {o.on(f.date(page.decision.decidedAt))}
            </p>
          ) : page.order.status !== "new" ? (
            <p role="status" className="rounded-md bg-accent-soft px-3 py-2.5 text-sm text-accent-strong print:hidden">
              {o.status(page.order.status)}
            </p>
          ) : null}
          {/* data-print-page: print.css leaves only the document on paper */}
          <div data-print-page="" className="flex flex-wrap justify-end gap-2 print:hidden">
            {/* LNK-06: the provider's payment page, only when the business made a payment link for this order */}
            {page.payUrl ? <PayButton url={page.payUrl} locale={locale} /> : null}
            {/* ORD-05 PDF: the PDF the business kept for this order, only when one exists */}
            {page.hasPdf ? (
              <a href={publicOrderPdfPath(token)} rel="nofollow noreferrer" className={buttonClasses("secondary", "sm")}>
                {tx.common.downloadPdf}
              </a>
            ) : null}
            <PrintButton label={page.hasPdf ? tx.common.print : tx.common.printOrSave} />
          </div>
          <OrderDocument
            data={{
              design: page.design,
              color: page.color,
              logoUrl: logoPublicUrl(page.logoPath),
              business: page.business,
              customer: page.customer,
              order: page.order,
              lines: page.lines,
              schedule: page.schedule,
            }}
            locale={locale}
          />
          {/* ORD-07: the order's deliveries and their tracking, while the business's plan holds the key */}
          <PublicDeliveries deliveries={page.deliveries} locale={locale} />
          {/* a new order waits for one answer, bound to what the page shows (its fingerprint) */}
          {page.fingerprint ? (
            <>
              <QuoteDecisionPanel token={token} fingerprint={page.fingerprint} subject="order" locale={locale} />
              {/* LEGAL-2 (4): the privacy notice (section 11); the contact only as the design shows it */}
              <>
                <LocalePrivacyNotice locale={locale} contact={{ business: page.business.name, email: page.design.showBusinessDetails ? page.business.email : null, phone: page.design.showBusinessDetails ? page.business.phone : null }} className="text-sm leading-relaxed text-ink-soft print:hidden" />
              </>
            </>
          ) : null}
          <PublicPageFooter builtWith={page.builtWith} className="print:hidden" locale={locale} />
        </main>
      </LocaleRoot>
    </BrandScope>
  );
}

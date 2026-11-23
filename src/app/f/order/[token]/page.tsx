import "@/features/print/print.css";

import type { Metadata } from "next";
import { headers } from "next/headers";
import { cache } from "react";

import { BrandScope } from "@/features/branding/components/brand-scope";
import { PublicBrandHeader, PublicPageFooter } from "@/features/branding/components/public-page";
import { logoPublicUrl } from "@/features/branding/logo";
import { OrderDocument } from "@/features/orders/components/order-document";
import { publicOrderPdfPath } from "@/features/orders/public";
import { PayButton } from "@/features/payment-links/components/pay-button";
import { getPublicOrder } from "@/features/orders/public-server";
import { ORDER_STATUS_LABELS } from "@/features/orders/schema";
import { PrintButton } from "@/features/print/components/print-button";
import { buttonClasses } from "@/components/ui/button";
import { QuoteDecisionPanel } from "@/features/quotes/components/quote-decision-panel";
import { PublicPrivacyNotice } from "@/features/privacy-center/components/public-privacy-notice";
import { clientIp } from "@/lib/keyed-ip-hash";
import { formatDate } from "@/lib/format";
import { BotPreviewPage } from "@/features/link-preview/components/bot-preview-page";
import { botPreviewMetadata } from "@/features/link-preview/bot-preview";
import { isPreviewBotRequest, loadBotPreview } from "@/features/link-preview/bot-request";
import { businessPreview, genericPreview, PREVIEW_TEXTS } from "@/lib/link-preview";
import { RATE_LIMITED_PAGE_TEXT } from "@/lib/public-rate-limit";
import { guardPublicPage } from "@/lib/public-sender-server";

type Props = { params: Promise<{ token: string }> };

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
  const t = PREVIEW_TEXTS.order;
  if (typeof page === "string") return { ...genericPreview(t.what, t.description), referrer: "no-referrer" };
  const business = "statusPage" in page ? page.business : page.business.name;
  return businessPreview({ ...t, business, logoUrl: logoPublicUrl(page.logoPath) }, { referrer: "no-referrer" });
}

const MESSAGES = {
  "not-found": "ההזמנה לא נמצאה, או שהקישור כבר לא בתוקף. לקבלת קישור חדש פנו לעסק ששלח אותו.",
  "rate-limited": RATE_LIMITED_PAGE_TEXT,
  "not-configured": "ההזמנה אינה זמינה כרגע.",
} as const;

/**
 * ORD-05: a numbered order as its customer sees it, through its secret link. No sign-in and no cookies; only what the order
 * confirmation shows (ORD-05 part one), in the business's design. A new order waits for the customer's answer: approve and
 * sign, or decline (as QUO-09). A cancelled order shows only its state; every other numbered order shows its state above it.
 */
export default async function PublicOrderPage({ params }: Props) {
  const { token } = await params;
  // WAB-05 follow-up: a listed preview bot gets one line, and nothing of the page is read or counted
  if (await isPreviewBotRequest()) return <BotPreviewPage kind="order" state={await loadBotPreview("order", token)} />;
  const page = await loadOrder(token);

  if (typeof page === "string") {
    return (
      <main className="mx-auto min-h-dvh w-full max-w-md px-5 py-10 sm:py-16">
        <p role="alert" className="rounded-md bg-danger-soft px-3 py-2.5 text-sm text-danger">
          {MESSAGES[page]}
        </p>
        <PublicPageFooter builtWith={false} />
      </main>
    );
  }

  if ("statusPage" in page) {
    return (
      // DSN-17: the family header and the business's colour, as on the full page
      <BrandScope color={page.color}>
        <main className="mx-auto min-h-dvh w-full max-w-md space-y-4 px-5 py-10 sm:py-16">
          <PublicBrandHeader logoUrl={logoPublicUrl(page.logoPath)} business={page.business} title="אישור הזמנה" subtitle={<bdi>{page.business}</bdi>} />
          <p role="status" className="rounded-md bg-warning-soft px-3 py-2.5 text-sm text-warning">
            {page.number ? (
              <>
                הזמנה{" "}
                <span dir="ltr" className="tabular-nums">
                  {page.number}
                </span>
                :{" "}
              </>
            ) : null}
            ההזמנה בוטלה על ידי העסק.
          </p>
          <p className="text-sm text-ink">
            לפרטים פנו אל <bdi>{page.business}</bdi>
            {page.phone ? (
              <>
                {" "}
                בטלפון{" "}
                <a href={`tel:${page.phone.replace(/[^\d+]/g, "")}`} dir="ltr" className="font-medium text-accent-strong underline-offset-4 hover:underline">
                  {page.phone}
                </a>
              </>
            ) : null}
            .
          </p>
          <PublicPageFooter builtWith={false} />
        </main>
      </BrandScope>
    );
  }

  return (
    // DSN-17: the whole page in the business's colour (the answer panel too, not only the document)
    <BrandScope color={page.color}>
      <main className="mx-auto min-h-dvh w-full max-w-4xl space-y-4 px-4 py-6 sm:px-6 sm:py-10">
        {page.decision ? (
          <p role="status" className={`rounded-md px-3 py-2.5 text-sm print:hidden ${page.decision.decision === "accepted" ? "bg-success-soft text-success" : "bg-warning-soft text-warning"}`}>
            {page.decision.decision === "accepted" ? "אישרת את ההזמנה" : "דחית את ההזמנה"} ב-{formatDate(page.decision.decidedAt)}.
          </p>
        ) : page.order.status !== "new" ? (
          <p role="status" className="rounded-md bg-accent-soft px-3 py-2.5 text-sm text-accent-strong print:hidden">
            מצב ההזמנה: {ORDER_STATUS_LABELS[page.order.status]}.
          </p>
        ) : null}
        {/* data-print-page: print.css leaves only the document on paper */}
        <div data-print-page="" className="flex flex-wrap justify-end gap-2 print:hidden">
          {/* LNK-06: the provider's payment page, only when the business made a payment link for this order */}
          {page.payUrl ? <PayButton url={page.payUrl} /> : null}
          {/* ORD-05 PDF: the PDF the business kept for this order, only when one exists */}
          {page.hasPdf ? (
            <a href={publicOrderPdfPath(token)} rel="nofollow noreferrer" className={buttonClasses("secondary", "sm")}>
              הורדת PDF
            </a>
          ) : null}
          <PrintButton label={page.hasPdf ? "הדפסה" : "הדפסה או שמירה כ-PDF"} />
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
        />
        {/* a new order waits for one answer, bound to what the page shows (its fingerprint) */}
        {page.fingerprint ? (
          <>
            <QuoteDecisionPanel token={token} fingerprint={page.fingerprint} subject="order" />
            {/* LEGAL-2 (4): the privacy notice (section 11); the contact only as the design shows it */}
            <PublicPrivacyNotice contact={{ business: page.business.name, email: page.design.showBusinessDetails ? page.business.email : null, phone: page.design.showBusinessDetails ? page.business.phone : null }} className="text-sm leading-relaxed text-ink-soft print:hidden" />
          </>
        ) : null}
        <PublicPageFooter builtWith={page.builtWith} className="print:hidden" />
      </main>
    </BrandScope>
  );
}

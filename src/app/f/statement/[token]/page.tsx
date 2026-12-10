import "@/features/print/print.css";

import type { Metadata } from "next";
import { headers } from "next/headers";

import { buttonClasses } from "@/components/ui/button";
import { BrandScope } from "@/features/branding/components/brand-scope";
import { LocaleRoot } from "@/features/customer-locale/components/locale-root";
import { BASE_LOCALE, resolveCustomerLocale } from "@/features/customer-locale/locale";
import { LanguageSwitch } from "@/features/customer-locale/components/language-switch";
import { customerTexts } from "@/features/customer-locale/texts";
import { PublicPageFooter } from "@/features/branding/components/public-page";
import { logoPublicUrl } from "@/features/branding/logo";
import { isPreviewBotRequest } from "@/features/link-preview/bot-request";
import { PrintButton } from "@/features/print/components/print-button";
import { StatementView } from "@/features/statements/components/statement-view";
import { publicStatementPdfPath } from "@/features/statements/public";
import { getPublicStatement } from "@/features/statements/public-server";
import { clientIp } from "@/lib/keyed-ip-hash";
import { genericPreview, PREVIEW_TEXTS } from "@/lib/link-preview";
import { guardPublicPage } from "@/lib/public-sender-server";

type Props = { params: Promise<{ token: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

/**
 * WAB-05 for BAL-04: the link's preview is always the generic one ("דף חשבון"), for people and bots alike, so the metadata
 * never reads the page (no view is counted for it) and never names the business or the customer. Not for search engines,
 * and the secret address never leaves in a Referer header.
 */
export async function generateMetadata(): Promise<Metadata> {
  const t = PREVIEW_TEXTS.statement;
  return { ...genericPreview(t.what, t.description), referrer: "no-referrer" };
}

// HEB-07: the page's fixed words in the customer's language (?lang=he|en, else the statement's contact; Hebrew by default)
const messages = (t: ReturnType<typeof customerTexts>) => ({
  "not-found": t.statement.notFound,
  "rate-limited": t.common.rateLimited,
  "not-configured": t.statement.notConfigured,
});

/**
 * BAL-04: the customer's statement through its secret link: no sign-in and no cookies; the open debt documents and their
 * balances, the totals and any credit, the payments of the last 12 months and the bank details (while the design shows them),
 * in the business's colours. Printable (GAP-11's print rules).
 */
export default async function PublicStatementPage({ params, searchParams }: Props) {
  const { token } = await params;
  const query = await searchParams;
  const lang = query.lang;
  // a listed preview bot gets one line, and the statement is never read for it (no view counted)
  if (await isPreviewBotRequest()) {
    return (
      <main className="mx-auto min-h-dvh w-full max-w-md px-5 py-10 sm:py-16">
        <p className="text-md text-ink">{PREVIEW_TEXTS.statement.what}</p>
      </main>
    );
  }
  // OPS-02 (owner (40) ב, (42) ד): the shared per-sender limit of the secret-link pages first; a "not found" counts one miss
  const page = await guardPublicPage(async () => getPublicStatement(token, clientIp(await headers())));
  const locale = resolveCustomerLocale({ override: lang, answered: typeof page === "string" ? null : page.locale });
  const tx = customerTexts(locale);

  if (typeof page === "string") {
    return (
      <LocaleRoot locale={locale}>
        <main className="mx-auto min-h-dvh w-full max-w-md px-5 py-10 sm:py-16">
          <h1 className="sr-only">{tx.statement.title}</h1>
          <p role="alert" className="rounded-md bg-danger-soft px-3 py-2.5 text-sm text-danger">
            {messages(tx)[page]}
          </p>
          <PublicPageFooter builtWith={false} locale={locale} />
        </main>
      </LocaleRoot>
    );
  }

  return (
    // DSN-17: the whole page in the business's colour (the buttons too, not only the statement)
    <BrandScope color={page.color}>
      <LocaleRoot locale={locale}>
        <main className="mx-auto min-h-dvh w-full max-w-4xl space-y-4 px-4 py-6 sm:px-6 sm:py-10">
          {/* owner (673) ב: the visitor may switch the page between Hebrew and English (the address only) */}
          <LanguageSwitch locale={locale} path={`/f/statement/${encodeURIComponent(token)}`} query={query} />
          {/* data-print-page: print.css leaves only the statement on paper */}
          <div data-print-page="" className="flex flex-wrap justify-end gap-2 print:hidden">
            {/* BAL-04: made on our server for this download, never stored; counts as one more opening of the page */}
            {/* HEB-07 (681) ב: the file in the page's language; ?lang only when the visitor switched away from the customer's own */}
            <a href={`${publicStatementPdfPath(token)}${locale === (page.locale ?? BASE_LOCALE) ? "" : `?lang=${locale}`}`} rel="nofollow" className={buttonClasses("secondary", "sm")}>
              {tx.common.downloadPdf}
            </a>
            <PrintButton label={tx.common.print} />
          </div>
          <StatementView data={page} logoUrl={logoPublicUrl(page.logoPath)} locale={locale} />
          <PublicPageFooter builtWith={page.builtWith} className="print:hidden" locale={locale} />
        </main>
      </LocaleRoot>
    </BrandScope>
  );
}

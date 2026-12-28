import type { Metadata } from "next";
import { headers } from "next/headers";

import { BrandScope } from "@/features/branding/components/brand-scope";
import { PublicBrandHeader, PublicPageFooter } from "@/features/branding/components/public-page";
import { logoPublicUrl } from "@/features/branding/logo";
import { LanguageSwitch } from "@/features/customer-locale/components/language-switch";
import { LocaleRoot } from "@/features/customer-locale/components/locale-root";
import { LocalePrivacyNotice } from "@/features/customer-locale/components/privacy-notice";
import { resolveCustomerLocale } from "@/features/customer-locale/locale";
import { isPreviewBotRequest } from "@/features/link-preview/bot-request";
import { PublicCsatForm } from "@/features/ticket-survey/components/public-csat-form";
import { csatSubmitPath } from "@/features/ticket-survey/public";
import { getPublicCsat } from "@/features/ticket-survey/public-server";
import { CSAT_PREVIEW, csatTexts } from "@/features/ticket-survey/texts";
import { clientIp } from "@/lib/keyed-ip-hash";
import { genericPreview } from "@/lib/link-preview";
import { RATE_LIMITED_PAGE_TEXT } from "@/lib/public-rate-limit";
import { guardPublicPage } from "@/lib/public-sender-server";

type Props = { params: Promise<{ token: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

/**
 * WAB-05 for the survey page: the link's preview is always the generic one, for people and bots alike, so the metadata never
 * reads the page (a read counts a call) and never names the business or the person. Not for search engines, and the secret
 * address never leaves in a Referer header.
 */
export async function generateMetadata(): Promise<Metadata> {
  return { ...genericPreview(CSAT_PREVIEW.what, CSAT_PREVIEW.description), referrer: "no-referrer" };
}

/**
 * TKT-05 (owner's answer (1031) א): the customer's answer to a closed ticket's satisfaction survey, by a personal link
 * the business sent: no sign-in and no cookies. A score 1..5 and an optional comment, once per link.
 */
export default async function PublicCsatPage({ params, searchParams }: Props) {
  const { token } = await params;
  const query = await searchParams;
  // a listed preview bot gets one line, and the page is never read for it (nothing counted, nothing shown)
  if (await isPreviewBotRequest()) {
    return (
      <main className="mx-auto min-h-dvh w-full max-w-md px-5 py-10 sm:py-16">
        <p className="text-md text-ink">{CSAT_PREVIEW.what}</p>
      </main>
    );
  }
  // OPS-02: the shared per-sender limit of the secret-link pages first; a "not found" counts one miss
  const page = await guardPublicPage(async () => getPublicCsat(token, clientIp(await headers())));
  // HEB-07: the page's fixed words in the customer's language (?lang=he|en, else the survey's customer; Hebrew by default)
  const locale = resolveCustomerLocale({ override: query.lang, answered: typeof page === "string" ? null : page.locale });
  const t = csatTexts(locale);

  if (typeof page === "string") {
    const message = page === "rate-limited" ? RATE_LIMITED_PAGE_TEXT : page === "not-configured" ? t.notConfigured : t.notFound;
    return (
      <LocaleRoot locale={locale}>
        <main className="mx-auto min-h-dvh w-full max-w-md px-5 py-10 sm:py-16">
          <h1 className="sr-only">{t.title}</h1>
          <p role="alert" className="rounded-md bg-danger-soft px-3 py-2.5 text-sm text-danger">
            {message}
          </p>
          <PublicPageFooter builtWith={false} locale={locale} />
        </main>
      </LocaleRoot>
    );
  }

  return (
    // FLD-04 / DSN-17: the business's colour (corrected for contrast) on its own page
    <BrandScope color={page.color}>
      <LocaleRoot locale={locale}>
        <main className="mx-auto min-h-dvh w-full max-w-md space-y-6 px-5 py-10 sm:py-16">
          <LanguageSwitch locale={locale} path={`/f/csat/${encodeURIComponent(token)}`} query={query} />
          <PublicBrandHeader logoUrl={logoPublicUrl(page.logoPath)} business={page.business} title={t.title} subtitle={page.business} locale={locale} />
          {page.status === "answered" ? (
            <p role="status" className="rounded-md bg-success-soft px-4 py-3 text-md text-success">
              {t.answered}
            </p>
          ) : (
            <>
              <PublicCsatForm submitPath={csatSubmitPath(token)} business={page.business} locale={locale} />
              <LocalePrivacyNotice locale={locale} contact={page.notice} className="text-sm leading-relaxed text-ink-soft" />
            </>
          )}
          <PublicPageFooter builtWith={page.builtWith} className="mt-10" locale={locale} />
        </main>
      </LocaleRoot>
    </BrandScope>
  );
}

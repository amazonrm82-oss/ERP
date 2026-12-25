import type { Metadata } from "next";
import { headers } from "next/headers";

import { BrandScope } from "@/features/branding/components/brand-scope";
import { PublicBrandHeader, PublicPageFooter } from "@/features/branding/components/public-page";
import { logoPublicUrl } from "@/features/branding/logo";
import { isPreviewBotRequest } from "@/features/link-preview/bot-request";
import { PreferencesForm } from "@/features/preferences/components/preferences-form";
import { UnsubscribeConfirm } from "@/features/preferences/components/unsubscribe-confirm";
import { LanguageSwitch } from "@/features/customer-locale/components/language-switch";
import { LocaleRoot } from "@/features/customer-locale/components/locale-root";
import { resolveCustomerLocale } from "@/features/customer-locale/locale";
import { customerTexts } from "@/features/customer-locale/texts";
import { getPreferencesPage } from "@/features/preferences/public-server";
import { clientIp } from "@/lib/keyed-ip-hash";
import { genericPreview, PREVIEW_TEXTS } from "@/lib/link-preview";
import { guardPublicPage } from "@/lib/public-sender-server";

type Props = { params: Promise<{ token: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

/**
 * CNS-10: the preview of the link is always the generic one, for people and bots alike, so the metadata never reads the page
 * (no call is counted for it). Not for search engines; the secret address never leaves in a Referer header.
 */
export async function generateMetadata(): Promise<Metadata> {
  const t = PREVIEW_TEXTS.preferences;
  return { ...genericPreview(t.what, t.description), referrer: "no-referrer" };
}

/**
 * CNS-10 (owner's answer (225) א): the customer's preferences page through a secret link: no sign-in and no cookies; the
 * business's name and brand, and one switch per channel. Never the customer's name, phone or email. A replaced link (an
 * older message) only unsubscribes its own channel.
 */
export default async function PublicPreferencesPage({ params, searchParams }: Props) {
  const { token } = await params;
  const query = await searchParams;
  // a listed preview bot gets one line, and the page is never read for it (no call counted)
  if (await isPreviewBotRequest()) {
    return (
      <main className="mx-auto min-h-dvh w-full max-w-md px-5 py-10 sm:py-16">
        <p className="text-md text-ink">{PREVIEW_TEXTS.preferences.what}</p>
      </main>
    );
  }
  // OPS-02 (owner (40) ב, (42) ד): the shared per-sender limit of the secret-link pages first; a "not found" counts one miss
  const page = await guardPublicPage(async () => getPreferencesPage(token, clientIp(await headers())));
  // HEB-07: the page's fixed words in the customer's language (?lang=he|en, else the link's customer; Hebrew by default)
  const locale = resolveCustomerLocale({ override: query.lang, answered: typeof page === "string" ? null : page.locale });
  const tx = customerTexts(locale);
  const t = tx.prefs;
  const messages = { "not-found": t.notFound, "not-configured": t.notConfigured, "rate-limited": tx.common.rateLimited } as const;

  if (typeof page === "string") {
    return (
      <LocaleRoot locale={locale}>
        <main className="mx-auto min-h-dvh w-full max-w-md px-5 py-10 sm:py-16">
          <h1 className="sr-only">{t.title}</h1>
          <p role="alert" className="rounded-md bg-danger-soft px-3 py-2.5 text-sm text-danger">
            {messages[page]}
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
        <main className="mx-auto min-h-dvh w-full max-w-md px-5 py-10 sm:py-16">
          {/* HEB-07, owner (673) ב: the visitor may switch the page between Hebrew and English (the address only) */}
          <LanguageSwitch locale={locale} path={`/f/prefs/${encodeURIComponent(token)}`} query={query} />
          <PublicBrandHeader
            logoUrl={logoPublicUrl(page.logoPath)}
            business={page.business}
            title={t.title}
            subtitle={page.business}
            locale={locale}
          />
          <div className="mt-6">
            {page.full ? (
              <div className="space-y-4">
                <p className="text-md">{t.intro}</p>
                {/* CAP-07 double opt-in: the link a confirmation message carried */}
                {page.confirm ? <p className="text-md font-medium">{t.confirmIntro(page.channel)}</p> : null}
                {page.unsubscribeOnly ? <p className="text-sm text-ink-soft">{t.unsubscribeOnly}</p> : null}
                <PreferencesForm token={token} channels={page.channels} unsubscribeOnly={page.unsubscribeOnly} locale={locale} />
              </div>
            ) : (
              <div className="space-y-4">
                <p className="text-md text-ink-soft">{t.unsubscribeOnly}</p>
                <UnsubscribeConfirm token={token} channel={page.channel} full={false} locale={locale} />
              </div>
            )}
          </div>
          <p className="mt-6 text-sm text-ink-soft">{t.draft}</p>
          <PublicPageFooter builtWith={page.builtWith} locale={locale} />
        </main>
      </LocaleRoot>
    </BrandScope>
  );
}

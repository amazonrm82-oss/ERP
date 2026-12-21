import type { Metadata } from "next";
import { headers } from "next/headers";

import { BrandScope } from "@/features/branding/components/brand-scope";
import { PublicBrandHeader, PublicPageFooter } from "@/features/branding/components/public-page";
import { logoPublicUrl } from "@/features/branding/logo";
import { isPreviewBotRequest } from "@/features/link-preview/bot-request";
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

/** CNS-09: always the generic preview (the metadata never reads the page); not indexed; no Referer. */
export async function generateMetadata(): Promise<Metadata> {
  const t = PREVIEW_TEXTS.preferences;
  return { ...genericPreview(t.what, t.description), referrer: "no-referrer" };
}

/**
 * CNS-09 (owner's answer (225) א): the page the unsubscribe link of a message opens. Opening it changes nothing; the button
 * posts the unsubscribe (a mail program's one-click unsubscribe posts to the same route). Never the customer's details.
 */
export default async function PublicUnsubscribePage({ params, searchParams }: Props) {
  const { token } = await params;
  const query = await searchParams;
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
          <h1 className="sr-only">{t.unsubscribeTitle}</h1>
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
          <LanguageSwitch locale={locale} path={`/f/unsub/${encodeURIComponent(token)}`} query={query} />
          <PublicBrandHeader
            logoUrl={logoPublicUrl(page.logoPath)}
            business={page.business}
            title={t.unsubscribeTitle}
            subtitle={page.business}
            locale={locale}
          />
          <div className="mt-6">
            <UnsubscribeConfirm token={token} channel={page.channel} full={page.full} locale={locale} />
          </div>
          <p className="mt-6 text-sm text-ink-soft">{t.draft}</p>
          <PublicPageFooter builtWith={page.builtWith} locale={locale} />
        </main>
      </LocaleRoot>
    </BrandScope>
  );
}

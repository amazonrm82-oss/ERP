import type { Metadata } from "next";
import { headers } from "next/headers";

import { NoteText } from "@/features/activities/components/note-text";
import { BrandScope } from "@/features/branding/components/brand-scope";
import { HebrewOnlyNote, HebrewPart, LocaleRoot } from "@/features/customer-locale/components/locale-root";
import { resolveCustomerLocale, typedDir } from "@/features/customer-locale/locale";
import { LanguageSwitch } from "@/features/customer-locale/components/language-switch";
import { customerTexts } from "@/features/customer-locale/texts";
import { PublicBrandHeader, PublicPageFooter } from "@/features/branding/components/public-page";
import { logoPublicUrl } from "@/features/branding/logo";
import { isPreviewBotRequest } from "@/features/link-preview/bot-request";
import { SignPanel } from "@/features/signatures/components/sign-panel";
import { PublicPrivacyNotice } from "@/features/privacy-center/components/public-privacy-notice";
import { publicSignaturePdfPath, signatureDateText, signatureDayText } from "@/features/signatures/public";
import { getPublicSignature } from "@/features/signatures/public-server";
import { clientIp } from "@/lib/keyed-ip-hash";
import { genericPreview } from "@/lib/link-preview";
import { guardPublicPage } from "@/lib/public-sender-server";

type Props = { params: Promise<{ token: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

const DESCRIPTION = "מסמך לקריאה ולחתימה מהטלפון";

// SGN-02: the link's preview names nothing (no business, no customer, no title) and reads nothing, so a preview never counts
// as a view; not for search engines, and the secret address never leaves in a Referer header
export const metadata: Metadata = { ...genericPreview("מסמך לחתימה", DESCRIPTION), referrer: "no-referrer" };

// HEB-07: the page's fixed words in the customer's language (?lang=he|en, else the document's customer; Hebrew by default)
const messages = (t: ReturnType<typeof customerTexts>) => ({
  "not-found": t.sign.notFound,
  "rate-limited": t.common.rateLimited,
  "not-configured": t.sign.notConfigured,
});

/**
 * SGN-02 (owner, 9 November 2026, answer (191) א): a document filled from a template and sent from a record, as its customer
 * sees it through its secret link. No sign-in and no cookies; only what the page shows. The customer reads it and signs; a
 * cancelled or expired document shows only its state.
 */
export default async function PublicSignaturePage({ params, searchParams }: Props) {
  const { token } = await params;
  const query = await searchParams;
  const lang = query.lang;
  // a listed preview bot reads nothing and counts nothing
  if (await isPreviewBotRequest()) {
    return (
      <main className="mx-auto min-h-dvh w-full max-w-md px-5 py-10 sm:py-16">
        <p className="text-md text-ink">{DESCRIPTION}</p>
      </main>
    );
  }
  // OPS-02: the shared per-sender limit of the secret-link pages first; a "not found" answer counts as one miss
  const page = await guardPublicPage(async () => getPublicSignature(token, clientIp(await headers())));
  const locale = resolveCustomerLocale({ override: lang, answered: typeof page === "string" ? null : page.locale });
  const tx = customerTexts(locale);
  const s = tx.sign;
  // the dates in the customer's language (Hebrew = as before)
  const dateTag = locale === "en" ? "en-IL" : undefined;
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
      <BrandScope color={page.color}>
        <LocaleRoot locale={locale}>
          <main className="mx-auto min-h-dvh w-full max-w-md space-y-4 px-5 py-10 sm:py-16">
            {/* owner (673) ב: the visitor may switch the page between Hebrew and English (the address only) */}
            <LanguageSwitch locale={locale} path={`/f/sign/${encodeURIComponent(token)}`} query={query} />
            <PublicBrandHeader logoUrl={logoPublicUrl(page.logoPath)} business={page.business} title={page.title} subtitle={<bdi>{page.business}</bdi>} locale={locale} />
            <p role="status" className="rounded-md bg-warning-soft px-3 py-2.5 text-sm text-warning">
              {s[page.state]}
            </p>
            {contact(page.business, page.phone)}
            <PublicPageFooter builtWith={false} locale={locale} />
          </main>
        </LocaleRoot>
      </BrandScope>
    );
  }

  return (
    // DSN-17: the whole page in the business's colour
    <BrandScope color={page.color}>
      <LocaleRoot locale={locale}>
        <main className="mx-auto min-h-dvh w-full max-w-3xl space-y-4 px-4 py-6 sm:px-6 sm:py-10">
          {/* owner (673) ב: the visitor may switch the page between Hebrew and English (the address only) */}
          <LanguageSwitch locale={locale} path={`/f/sign/${encodeURIComponent(token)}`} query={query} />
          <PublicBrandHeader logoUrl={logoPublicUrl(page.logoPath)} business={page.business} title={page.title} subtitle={<bdi>{page.business}</bdi>} locale={locale} />
          {page.status === "signed" ? (
            <p role="status" className="rounded-md bg-success-soft px-3 py-2.5 text-sm text-success">
              {page.signedAt ? s.signedOn(signatureDateText(page.signedAt, page.timeZone, dateTag)) : s.signed}{" "}
              {/* (223) ב: the signed PDF, through the link it was signed with (it may take a moment to be made) */}
              <a href={publicSignaturePdfPath(token)} className="font-medium underline">
                {s.downloadSigned}
              </a>
            </p>
          ) : page.expiresAt ? (
            <p className="text-sm text-ink-soft">{s.validUntil(signatureDayText(page.expiresAt, page.timeZone, dateTag))}</p>
          ) : null}
          {page.status === "signed" && page.textErased ? <p className="text-sm text-ink-soft">{s.textErased}</p> : null}
          <article dir={typedDir(locale)} className="rounded-lg border border-line bg-surface p-4 sm:p-6">
            <NoteText text={page.body} className="text-md text-ink" />
          </article>
          {page.fingerprint ? (
            <>
              <SignPanel token={token} fingerprint={page.fingerprint} fields={page.fields} locale={locale} />
              {/* LEGAL-2 (4): the privacy notice (section 11) */}
              <>
                <HebrewOnlyNote text={tx.legal.translationNote} className="text-sm text-ink-soft print:hidden" />
                <HebrewPart locale={locale}>
                  <PublicPrivacyNotice contact={{ business: page.business, email: null, phone: page.phone }} className="text-sm leading-relaxed text-ink-soft" />
                </HebrewPart>
              </>
            </>
          ) : null}
          <PublicPageFooter builtWith={page.builtWith} locale={locale} />
        </main>
      </LocaleRoot>
    </BrandScope>
  );
}

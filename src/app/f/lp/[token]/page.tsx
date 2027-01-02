import type { Metadata } from "next";
import { headers } from "next/headers";
import type { ReactNode } from "react";
import { cache } from "react";

import { buttonClasses } from "@/components/ui/button";
import { ChatIcon, CheckIcon, PhoneIcon } from "@/components/ui/icons";
import { BrandScope } from "@/features/branding/components/brand-scope";
import { PublicBrandHeader, PublicPageFooter } from "@/features/branding/components/public-page";
import { logoPublicUrl } from "@/features/branding/logo";
import { PublicCardForm } from "@/features/business-cards/components/public-card-form";
import { landingPageSubmitPath } from "@/features/landing-pages/paths";
import type { PublicLandingPage } from "@/features/landing-pages/public";
import { getPublicLandingPage, landingPageFloodCaptcha } from "@/features/landing-pages/public-server";
import { TURNSTILE_ACTIONS } from "@/features/auth/turnstile";
import { BotPreviewPage } from "@/features/link-preview/components/bot-preview-page";
import { botPreviewMetadata } from "@/features/link-preview/bot-preview";
import { isPreviewBotRequest, loadBotPreview } from "@/features/link-preview/bot-request";
import { PublicPrivacyNotice } from "@/features/privacy-center/components/public-privacy-notice";
import { clientIp } from "@/lib/keyed-ip-hash";
import { businessPreview, genericPreview, PREVIEW_TEXTS } from "@/lib/link-preview";
import { RATE_LIMITED_PAGE_TEXT } from "@/lib/public-rate-limit";

type Props = { params: Promise<{ token: string }> };

// WAB-05: the link's preview and the page share ONE read per request (landing_page_public counts a view)
const loadPage = cache(async (token: string) => getPublicLandingPage(token, clientIp(await headers())));

/** WAB-05: the link's preview: the page's headline, the business's display name and logo. */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  // a listed preview bot gets the display name and logo only; the page's own read (which counts a view) never runs for it
  if (await isPreviewBotRequest()) return botPreviewMetadata("landing", await loadBotPreview("landing", (await params).token));
  const page = await loadPage((await params).token);
  const t = PREVIEW_TEXTS.landing;
  if (typeof page === "string") return genericPreview(t.what, t.description);
  return businessPreview({ what: t.what, joiner: t.joiner, business: page.business, logoUrl: logoPublicUrl(page.brand.logoPath), description: page.headline });
}

const MESSAGES = {
  "not-found": "הדף לא נמצא או שאינו פעיל.",
  "rate-limited": RATE_LIMITED_PAGE_TEXT,
  "not-configured": "הדף אינו זמין כרגע.",
} as const;

/** The text blocks, arranged by the page's template. */
function Blocks({ page }: { page: PublicLandingPage }) {
  if (page.blocks.length === 0) return null;
  if (page.template === "benefits") {
    return (
      <ul className="mt-8 grid gap-3" aria-label="יתרונות">
        {page.blocks.map((b, i) => (
          <li key={i} className="flex gap-3 rounded-lg border border-line bg-surface p-4">
            <span aria-hidden="true" className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-accent text-on-accent">
              <CheckIcon className="size-4" />
            </span>
            <div className="min-w-0">
              {b.title ? <h2 className="font-semibold break-words">{b.title}</h2> : null}
              <p className="whitespace-pre-wrap break-words text-ink-soft">{b.body}</p>
            </div>
          </li>
        ))}
      </ul>
    );
  }
  if (page.template === "event") {
    return (
      <dl className="mt-8 divide-y divide-line rounded-lg border border-line bg-surface">
        {page.blocks.map((b, i) => (
          <div key={i} className="px-4 py-3">
            {b.title ? <dt className="font-semibold break-words">{b.title}</dt> : null}
            <dd className="whitespace-pre-wrap break-words text-ink-soft">{b.body}</dd>
          </div>
        ))}
      </dl>
    );
  }
  return (
    <div className="mt-8 space-y-6">
      {page.blocks.map((b, i) => (
        <section key={i} className="space-y-1">
          {b.title ? <h2 className="text-lead font-semibold break-words">{b.title}</h2> : null}
          <p className="whitespace-pre-wrap break-words">{b.body}</p>
        </section>
      ))}
    </div>
  );
}

/** CMP-06: a landing page of the business, under our own domain. No sign-in, no cookies; only what the business wrote. */
export default async function PublicLandingPageView({ params }: Props) {
  const { token } = await params;
  // a listed preview bot gets one line, and nothing of the page is read or counted
  if (await isPreviewBotRequest()) return <BotPreviewPage kind="landing" state={await loadBotPreview("landing", token)} />;
  const page = await loadPage(token);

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

  const logoUrl = logoPublicUrl(page.brand.logoPath);
  const imageUrl = logoPublicUrl(page.imagePath);
  // CAP-12 (owner (1155) א): the Turnstile widget only while the form is flooded
  const captchaSiteKey = page.form ? await landingPageFloodCaptcha(token, clientIp(await headers())) : null;
  const offer = page.template === "offer";
  const contact =
    page.phone || page.whatsapp ? (
      <ul className="mt-6 grid gap-2" aria-label="דרכים ליצירת קשר">
        {page.phone ? (
          <li>
            <a href={`tel:${page.phone.replace(/[^\d+]/g, "")}`} className={buttonClasses("secondary", "md", "w-full justify-start")}>
              <PhoneIcon className="size-4.5" aria-hidden="true" />
              <span>
                חיוג <span dir="ltr">{page.phone}</span>
              </span>
            </a>
          </li>
        ) : null}
        {page.whatsapp ? (
          <li>
            <a href={`https://wa.me/${page.whatsapp}`} target="_blank" rel="noopener noreferrer" className={buttonClasses("secondary", "md", "w-full justify-start")}>
              <ChatIcon className="size-4.5" aria-hidden="true" />
              <span>הודעה ב-WhatsApp</span>
              <span className="sr-only"> (נפתח בחלון חדש)</span>
            </a>
          </li>
        ) : null}
      </ul>
    ) : null;
  const form: ReactNode = page.form ? (
    <section aria-labelledby="lp-form" className="mt-8 space-y-4 rounded-lg border border-line bg-surface p-4">
      <h2 id="lp-form" className="text-lead font-semibold">
        {page.template === "event" ? "הרשמה" : "השאירו פרטים"}
      </h2>
      <PublicCardForm token={token} rep={page.business} submitPath={landingPageSubmitPath(token)} doneLine={page.thanks ?? "נחזור אליכם בהקדם."} submitLabel={page.buttonLabel}
        captchaSiteKey={captchaSiteKey}
        captchaAction={TURNSTILE_ACTIONS.landingPage}
      />
      {/* LEGAL-2 (4): the privacy notice (section 11); the phone only when the page shows it */}
      <PublicPrivacyNotice contact={{ business: page.business, email: null, phone: page.phone }} className="text-sm leading-relaxed text-ink-soft" />
    </section>
  ) : null;

  return (
    // FLD-04 / DSN-17: the business's colour (corrected for contrast) on its own page
    <BrandScope color={page.brand.color}>
      <main className="mx-auto min-h-dvh w-full max-w-md px-5 py-10 sm:py-16">
        <PublicBrandHeader
          logoUrl={logoUrl}
          business={page.business}
          title={page.headline}
          subtitle={page.business}
          className={offer ? "rounded-lg border-2 border-accent bg-surface p-5" : undefined}
        >
          {page.subheadline ? <p className="mt-3 whitespace-pre-wrap break-words text-lead">{page.subheadline}</p> : null}
        </PublicBrandHeader>
        {imageUrl ? (
          // (1156) ב: the business's own image from the public bucket; its alt is the headline
          // eslint-disable-next-line @next/next/no-img-element -- a customer's image from Storage, any size
          <img src={imageUrl} alt={page.headline} className="mt-6 max-h-80 w-full rounded-lg border border-line object-cover" />
        ) : null}
        {offer ? form : null}
        <Blocks page={page} />
        {contact}
        {offer ? null : form}
        <PublicPageFooter builtWith={page.builtWith} />
      </main>
    </BrandScope>
  );
}

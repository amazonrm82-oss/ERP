import type { Metadata } from "next";

import { MAIN_CONTENT_ID } from "@/components/skip-link";
import styles from "@/features/landing/components/landing.module.css";
import { PricingSection } from "@/features/landing/components/pricing-section";
import { LandingFooter, LandingNav } from "@/features/landing/components/sections";
import { landingPageHref, landingSource, pricingPageSource, signupClickHref, signupPartnerCode } from "@/features/landing/measure";
import { readPublicPlans } from "@/features/landing/price-list-server";
import { providerReadiness, waitingForProvider } from "@/features/landing/provider-readiness";
import { publicPageMetadata } from "@/features/seo/page-metadata";
import { APP_NAME } from "@/lib/app";
import { paths } from "@/lib/paths";

// Issue 31 (1.3, owner (1089) א): the price list's own page. The same content as the home page's section always had (the cards
// with "מה כלול?", the monthly/annual switch, the comparison table and the "בכל החבילות" note), read through the same cached
// reader (LND-13: public.plans_public, an hour in unstable_cache); the home page keeps a short version at /#pricing. The
// description is the section's own heading, word for word (its lead line asks to click a card, which reads oddly in a search
// result).
export const metadata: Metadata = publicPageMetadata({
  title: `מחירון | ${APP_NAME}`,
  absoluteTitle: true,
  description: "מחיר ברור לחודש. בלי הפתעות.",
  path: paths.pricing,
  index: true,
});

// rendered per request like "/", so a failed read is never kept in a prerendered page and the provider readiness is current
export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** LND-14 (owner's condition on (1089) א): every sign-up button here goes through /go/signup with the source the home page
 * carries on (utm_source, folded the same way) and the partner code, so the press and the sign-up are counted as they were on
 * the home page. No visit is counted here: a visit is counted on `/` only. */
export default async function PricingPage({ searchParams }: Props) {
  const query = await searchParams;
  const source = landingSource(query.utm_source);
  const partner = signupPartnerCode(query.ref);
  // owner, 30 December 2026: a visitor with no utm_source counts as "pricing" (not "direct"); a carried source is kept as is
  const signupHref = signupClickHref(pricingPageSource(query.utm_source), partner);
  // its own link in the bar and the footer keeps the source too
  const pricingHref = landingPageHref(paths.pricing, source, partner);
  const plans = await readPublicPlans();
  const waiting = waitingForProvider(providerReadiness());
  return (
    <div className={styles.page}>
      <LandingNav signupHref={signupHref} pricingHref={pricingHref} />
      <main id={MAIN_CONTENT_ID} className="flex-1">
        <PricingSection plans={plans} waiting={waiting} signupHref={signupHref} heading="h1" />
      </main>
      <LandingFooter pricingHref={pricingHref} />
    </div>
  );
}

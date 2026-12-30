import type { Metadata } from "next";
import Link from "next/link";

import { MAIN_CONTENT_ID } from "@/components/skip-link";
import { shownFeatures } from "@/features/landing/catalog";
import { featureHelpHref, groupedFeatures } from "@/features/landing/feature-groups";
import { providerReadiness, sendingReady } from "@/features/landing/provider-readiness";
import styles from "@/features/landing/components/landing.module.css";
import { LandingFooter, LandingNav, SignupLink } from "@/features/landing/components/sections";
import { innerPageSignupHref } from "@/features/landing/measure";
import { APP_NAME } from "@/lib/app";
import { paths } from "@/lib/paths";
import { publicPageMetadata } from "@/features/seo/page-metadata";

// LND-20 v2 (5): public and listed in the sitemap, like the landing page; WEB-03: canonical and share texts
export const metadata: Metadata = publicPageMetadata({
  title: `כל היכולות | ${APP_NAME}`,
  absoluteTitle: true,
  description: "כל מה שיש ב-Mexuz היום: לידים, אנשי קשר, עסקאות, משימות, הצעות מחיר, תשלומים, דוחות ועוד.",
  path: paths.features,
  index: true,
});

// 1056 ב: rendered per request like "/", so the provider readiness (env booleans only, no database call) is current
// without a redeploy
export const dynamic = "force-dynamic";

/** LND-20 v2 (5): every capability that works today, from the landing catalog (texts unchanged), in the landing page's dark style. */
export default function FeaturesPage() {
  // 1056 ב: a capability that only works by sending is listed only while a sending provider is ready (booleans only)
  const features = shownFeatures(sendingReady(providerReadiness()));
  const groups = groupedFeatures(features);
  // owner, 30 December 2026: this page's sign-up buttons count through /go/signup with src=features
  const signupHref = innerPageSignupHref(paths.features);
  return (
    <div className={styles.page}>
      <LandingNav signupHref={signupHref} />
      <main id={MAIN_CONTENT_ID} className={`flex-1 ${styles.sec}`}>
        <div className={styles.wrap}>
          <span className={styles.eyebrow}>כל היכולות</span>
          <h1 className="mt-3 text-ln-h2">כל מה שיש במערכת</h1>
          <p className={`${styles.lead} mt-4 text-ln-lead`}>כל מה שברשימה הזו עובד היום.</p>
          {/* issue 31 (3.1, owner (1093) א): six groups with a jump row; the cards and their texts are the catalog's */}
          <nav aria-label="כל היכולות" className={styles.jump}>
            <ul>
              {groups.map((group) => (
                <li key={group.id}>
                  <a href={`#${group.id}`}>{group.title}</a>
                </li>
              ))}
            </ul>
          </nav>
          {groups.map((group) => (
            <section key={group.id} aria-labelledby={group.id} className={styles.featureGroup}>
              <h2 id={group.id} className="text-ln-h3">
                {group.title}
              </h2>
              <ul className={styles.featureList}>
                {group.features.map((feature) => {
                  const help = featureHelpHref(feature.key);
                  return (
                    <li key={feature.key}>
                      {/* a card links its help center guide only where a published one exists */}
                      <h3 className="text-lead font-bold">{help ? <Link href={help}>{feature.title}</Link> : feature.title}</h3>
                      <p>{feature.text}</p>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          <div className={styles.ctas}>
            <SignupLink href={signupHref} className={`${styles.btn} ${styles.primary}`}>
              הרשמה לתקופת ניסיון
            </SignupLink>
            <Link href={paths.landing} className={`${styles.btn} ${styles.ghost}`}>
              לדף הבית
            </Link>
          </div>
        </div>
      </main>
      <LandingFooter />
    </div>
  );
}

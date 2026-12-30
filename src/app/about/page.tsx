import type { Metadata } from "next";
import Link from "next/link";

import { MAIN_CONTENT_ID } from "@/components/skip-link";
import { ABOUT_LEAD, ABOUT_SECTIONS, ABOUT_TITLE } from "@/features/landing/about";
import styles from "@/features/landing/components/landing.module.css";
import { LandingFooter, LandingNav, Quote, SignupLink } from "@/features/landing/components/sections";
import { innerPageSignupHref } from "@/features/landing/measure";
import { FOOTER_CONTACT } from "@/features/landing/site-nav";
import { publicPageMetadata } from "@/features/seo/page-metadata";
import { APP_NAME } from "@/lib/app";
import { paths } from "@/lib/paths";
import { SUPPORT } from "@/lib/support";
import { SUPPORT_PHONE } from "@/lib/support-phone";

// WEB-01 (owner (512) א): public, static and listed in the sitemap, like /features; no database call and no cookie
export const metadata: Metadata = publicPageMetadata({
  title: `אודות | ${APP_NAME}`,
  absoluteTitle: true,
  description: "מה זה Mexuz ולמי היא מתאימה: מערכת לניהול לידים, לקוחות ועסקאות לעסקים קטנים ובינוניים בישראל.",
  path: paths.about,
  index: true,
});

/** WEB-01: what Mexuz is and who it is for, in the landing page's dark style (DRAFT texts in src/features/landing/about.ts). */
export default function AboutPage() {
  // owner, 30 December 2026: this page's sign-up buttons count through /go/signup with src=about
  const signupHref = innerPageSignupHref(paths.about);
  return (
    <div className={styles.page}>
      <LandingNav signupHref={signupHref} />
      <main id={MAIN_CONTENT_ID} className="flex-1">
        <div className={`${styles.wrap} ${styles.sec}`}>
          <span className={styles.eyebrow}>אודות</span>
          <h1 className="mt-3 text-ln-h2">{ABOUT_TITLE}</h1>
          <p className={`${styles.lead} mt-4 text-ln-lead`}>{ABOUT_LEAD}</p>
          <ul className={styles.featureList}>
            {ABOUT_SECTIONS.map((section) => (
              <li key={section.key}>
                <h2 className="text-lead font-bold">{section.title}</h2>
                {section.paragraphs.map((text) => (
                  <p key={text}>{text}</p>
                ))}
              </li>
            ))}
          </ul>
        </div>
        {/* issue 31 (3.3, owner (1095) ב): who stands behind the product (the home page's quote) and the ways to reach us
            (the footer's own links); no photo and no further business details */}
        <Quote />
        <div className={`${styles.wrap} ${styles.sec} ${styles.secTight}`}>
          <section aria-labelledby="about-contact" className={styles.aboutContact}>
            <h2 id="about-contact" className="text-ln-h3">
              {FOOTER_CONTACT.label}
            </h2>
            <ul>
              <li>
                <a href={SUPPORT.telHref} dir="ltr">
                  {SUPPORT_PHONE}
                </a>
              </li>
              <li>
                {/* as the help center's footer had it: a new tab, said to screen readers */}
                <a href={SUPPORT.whatsappHref} dir="ltr" target="_blank" rel="noopener noreferrer">
                  WhatsApp {SUPPORT_PHONE}
                  <span className="sr-only">(נפתח בחלון חדש)</span>
                </a>
              </li>
            </ul>
          </section>
          <div className={styles.ctas}>
            <SignupLink href={signupHref} className={`${styles.btn} ${styles.primary}`}>
              הרשמה לתקופת ניסיון
            </SignupLink>
            <Link href={paths.features} className={`${styles.btn} ${styles.ghost}`}>
              כל היכולות
            </Link>
          </div>
        </div>
      </main>
      <LandingFooter />
    </div>
  );
}

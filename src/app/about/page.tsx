import type { Metadata } from "next";
import Link from "next/link";

import { MAIN_CONTENT_ID } from "@/components/skip-link";
import { ABOUT_LEAD, ABOUT_SECTIONS, ABOUT_TITLE } from "@/features/landing/about";
import styles from "@/features/landing/components/landing.module.css";
import { LandingFooter, LandingNav } from "@/features/landing/components/sections";
import { publicPageMetadata } from "@/features/seo/page-metadata";
import { APP_NAME } from "@/lib/app";
import { paths } from "@/lib/paths";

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
  return (
    <div className={styles.page}>
      <LandingNav />
      <main id={MAIN_CONTENT_ID} className={`flex-1 ${styles.sec}`}>
        <div className={styles.wrap}>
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
          <div className={styles.ctas}>
            <Link href={paths.signup} className={`${styles.btn} ${styles.primary}`}>
              הרשמה לתקופת ניסיון
            </Link>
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

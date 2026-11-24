import type { Metadata } from "next";
import Link from "next/link";

import { MAIN_CONTENT_ID } from "@/components/skip-link";
import styles from "@/features/landing/components/landing.module.css";
import { LandingFooter, LandingNav } from "@/features/landing/components/sections";
import { statusView } from "@/features/health/status";
import { readSystemStatus } from "@/features/health/status-server";
import { publicPageMetadata } from "@/features/seo/page-metadata";
import { APP_NAME } from "@/lib/app";
import { paths } from "@/lib/paths";
import { SUPPORT } from "@/lib/support";

// WEB-06 (owner's answer (499) א): public, read per request; the check itself is cached (status-server.ts).
export const dynamic = "force-dynamic";

export const metadata: Metadata = publicPageMetadata({
  title: `מצב המערכת | ${APP_NAME}`,
  absoluteTitle: true,
  description: "האם Mexuz פועלת כרגע: בדיקה חיה של האתר והמערכת.",
  path: paths.status,
  index: true,
});

/** WEB-06: whether the system answers now, by OPS-05's health check, in the landing page's style. No history. */
export default async function StatusPage() {
  const view = statusView(await readSystemStatus());
  return (
    <div className={styles.page}>
      <LandingNav />
      <main id={MAIN_CONTENT_ID} className={`flex-1 ${styles.sec}`}>
        <div className={styles.wrap}>
          <span className={styles.eyebrow}>מצב המערכת</span>
          <section className={styles.statusCard} data-tone={view.tone} aria-live="polite">
            <span className={styles.statusDot} aria-hidden="true" />
            <div>
              <h1 className="text-ln-h2">{view.title}</h1>
              <p className="mt-2">{view.text}</p>
              <p className={`${styles.statusTime} mt-3`}>
                נבדק ב-<time dateTime={view.checkedAtIso}>{view.checkedAt}</time> (שעון ישראל). הבדיקה מתעדכנת בכל דקה.
              </p>
            </div>
          </section>
          <p className={`${styles.lead} mt-6`}>
            צריכים עזרה? אפשר להתקשר או לכתוב ב-WhatsApp:{" "}
            <a href={SUPPORT.telHref} dir="ltr" className={styles.statusLink}>
              {SUPPORT.phone}
            </a>
            {" · "}
            <a href={SUPPORT.whatsappHref} className={styles.statusLink}>
              WhatsApp
            </a>
          </p>
          <div className={styles.ctas}>
            <Link href={paths.help} className={`${styles.btn} ${styles.ghost}`}>
              מרכז העזרה
            </Link>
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

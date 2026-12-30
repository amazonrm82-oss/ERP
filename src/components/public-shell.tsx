import Link from "next/link";
import type { ReactNode } from "react";

import { MAIN_CONTENT_ID, SkipLink } from "@/components/skip-link";
import { Wordmark } from "@/components/wordmark";
import styles from "@/features/landing/components/landing.module.css";
import { LandingFooter } from "@/features/landing/components/sections";
import { paths } from "@/lib/paths";

/** Frame of the public pages (help center, legal documents, developers): reachable signed in or not. Issue 31 (1.4): the
 * marketing site's one footer, in its dark look, under the page's own light reading area. */
export function PublicShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col bg-surface">
      <SkipLink />
      <header className="border-b border-line">
        <div className="mx-auto flex w-full max-w-5xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <Link href={paths.landing} className="shrink-0 rounded-md">
            <Wordmark className="h-6 sm:h-7" />
          </Link>
          <nav aria-label="ניווט באתר" className="flex items-center gap-0.5 text-md whitespace-nowrap">
            <Link href={paths.help} className="flex min-h-10 items-center rounded-md px-2 hover:bg-canvas sm:px-3">
              מרכז עזרה
            </Link>
            <Link href={paths.home} className="flex min-h-10 items-center rounded-md px-2 font-medium sm:px-3 text-accent-strong hover:bg-canvas">
              כניסה למערכת
            </Link>
          </nav>
        </div>
      </header>
      <main id={MAIN_CONTENT_ID} className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 sm:px-6 sm:py-12">{children}</main>
      <div className={styles.chrome}>
        <LandingFooter />
      </div>
    </div>
  );
}

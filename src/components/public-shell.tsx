import type { ReactNode } from "react";

import { MAIN_CONTENT_ID } from "@/components/skip-link";
import styles from "@/features/landing/components/landing.module.css";
import { LandingFooter, LandingNav } from "@/features/landing/components/sections";

/** Frame of the public pages (help center, legal documents, developers): reachable signed in or not. Issue 31 (1.4, 1.5): the
 * marketing site's own top bar (its skip link first) and footer, in their dark look, around the page's own light reading area.
 * `signupHref`: the help center passes its counting link (src=help, owner 30 December 2026); legal texts and developers keep
 * the bar's /signup. */
export function PublicShell({ children, signupHref }: { children: ReactNode; signupHref?: string }) {
  return (
    <div className="flex min-h-dvh flex-col bg-surface">
      <div className={`${styles.chrome} ${styles.chromeBar}`}>
        <LandingNav signupHref={signupHref} />
      </div>
      <main id={MAIN_CONTENT_ID} className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 sm:px-6 sm:py-12">{children}</main>
      <div className={styles.chrome}>
        <LandingFooter />
      </div>
    </div>
  );
}

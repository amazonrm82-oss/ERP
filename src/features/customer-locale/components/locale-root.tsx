import type { ReactNode } from "react";

import { localeDir, type CustomerLocale } from "../locale";

/**
 * HEB-07: the root of a customer page in the customer's language. The document itself stays <html lang="he" dir="rtl">
 * (the root layout serves every page); an English page sets lang and dir on its own root, which the browser, screen readers
 * and the logical CSS properties (ps-, me-, text-start) follow. A Hebrew page renders exactly as before: no extra element.
 */
export function LocaleRoot({ locale, children }: { locale: CustomerLocale; children: ReactNode }) {
  if (locale === "he") return <>{children}</>;
  return (
    <div lang="en" dir={localeDir(locale)}>
      {children}
    </div>
  );
}

/**
 * HEB-07: a Hebrew part of an English page (a legal wording that stays in Hebrew, the privacy notice), marked as Hebrew and
 * right to left for the reader and screen readers (WCAG 3.1.2, language of parts). Nothing on a Hebrew page.
 */
export function HebrewPart({ locale, children }: { locale: CustomerLocale; children: ReactNode }) {
  if (locale === "he") return <>{children}</>;
  return (
    <div lang="he" dir="rtl">
      {children}
    </div>
  );
}

/**
 * HEB-07: the privacy notice (LEGAL-2, a versioned legal wording) is shown in Hebrew only; an English page says so in a
 * line before it. Nothing on a Hebrew page.
 */
export function HebrewOnlyNote({ text, className }: { text: string | null; className?: string }) {
  if (!text) return null;
  return (
    <p lang="en" className={className}>
      {text}
    </p>
  );
}

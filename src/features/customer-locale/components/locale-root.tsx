import type { ReactNode } from "react";

import { BASE_LOCALE, localeDir, type CustomerLocale } from "../locale";
import { customerTexts } from "../texts";

/**
 * HEB-07: the root of a customer page in the customer's language. The document itself stays <html lang="he" dir="rtl">
 * (the root layout serves every page); a page in another language sets lang and dir on its own root, which the browser,
 * screen readers and the logical CSS properties (ps-, me-, text-start) follow. A Hebrew page renders exactly as before.
 */
export function LocaleRoot({ locale, children }: { locale: CustomerLocale; children: ReactNode }) {
  if (locale === BASE_LOCALE) return <>{children}</>;
  return (
    <div lang={locale} dir={localeDir(locale)}>
      {children}
    </div>
  );
}

/**
 * HEB-07: a Hebrew part of a page in another language (a legal wording that stays in Hebrew, the privacy notice), marked
 * as Hebrew and right to left for the reader and screen readers (WCAG 3.1.2, language of parts). Nothing on a Hebrew page.
 */
export function HebrewPart({ locale, children }: { locale: CustomerLocale; children: ReactNode }) {
  if (locale === BASE_LOCALE) return <>{children}</>;
  return (
    <div lang="he" dir="rtl">
      {children}
    </div>
  );
}

/**
 * HEB-07, owner (680) ב: under a legal wording shown in Hebrew (the binding text: what the customer agrees to and what is
 * recorded, with its registered version), a page in another language shows that wording's translation, marked as a draft,
 * and a line saying that the Hebrew wording is the binding one. Nothing on a Hebrew page, or without a translation.
 */
export function LegalTranslation({ locale, children, className }: { locale: CustomerLocale; children?: ReactNode; className?: string }) {
  const legal = customerTexts(locale).legal;
  if (locale === BASE_LOCALE || !legal.draftLabel || children === null || children === undefined || children === "") return null;
  return (
    <div lang={locale} dir={localeDir(locale)} className={className ?? "space-y-1 text-sm text-ink-soft"} data-legal-translation="">
      <p>
        <span className="font-semibold">{legal.draftLabel}</span> {children}
      </p>
      {legal.binding ? <p className="font-medium">{legal.binding}</p> : null}
    </div>
  );
}

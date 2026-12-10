import { PublicPrivacyNotice } from "@/features/privacy-center/components/public-privacy-notice";
import type { PublicNoticeContact } from "@/features/privacy-center/wordings";

import { BASE_LOCALE, type CustomerLocale } from "../locale";
import { customerTexts } from "../texts";
import { HebrewPart, LegalTranslation } from "./locale-root";

/**
 * LEGAL-2 (4) with HEB-07 (680) ב: the privacy notice of a customer page. On a Hebrew page exactly PublicPrivacyNotice; on a
 * page in another language the Hebrew notice (the binding wording, PRIVACY_NOTICE_VERSION) and its draft translation.
 */
export function LocalePrivacyNotice({ locale, contact, className }: { locale: CustomerLocale; contact: PublicNoticeContact; className?: string }) {
  if (locale === BASE_LOCALE) return <PublicPrivacyNotice contact={contact} className={className} />;
  const translate = customerTexts(locale).legal.privacyNotice;
  return (
    <>
      <HebrewPart locale={locale}>
        <PublicPrivacyNotice contact={contact} className={className} />
      </HebrewPart>
      {translate ? (
        <LegalTranslation locale={locale} className={`space-y-1 text-sm text-ink-soft${className?.includes("print:hidden") ? " print:hidden" : ""}`}>
          {translate(contact).map((part, index) =>
            part.ltr ? (
              <bdi key={index} dir="ltr">
                {part.text}
              </bdi>
            ) : (
              <span key={index}>{part.text}</span>
            ),
          )}
        </LegalTranslation>
      ) : null}
    </>
  );
}

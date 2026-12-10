import { BASE_LOCALE, LOCALE_FILES } from "./locales";
import { EN_TEXTS_VERSION } from "./locales/en";
import type { CustomerTexts } from "./locales/types";
import { own } from "./own";
import type { CustomerLocale } from "./locale";

// HEB-07: the fixed words of the customer pages and the customer's PDFs, per language. Each language is one file of
// ./locales (owner (682) ב); this module only looks them up. The base language's entries ARE today's texts, character for
// character (tests/unit/customer-locale-hebrew-unchanged.test.ts). The other files are DRAFT wording until a native editor
// goes over them. What a business typed (titles, line names, notes, terms, template bodies) is never translated. Legal
// wordings with a registered version (the signing and accepting checkboxes, the privacy notice) stay in Hebrew, the binding
// text, with a draft translation under them on a page in another language (owner (680) ב).

export type { CustomerTexts };
export { EN_TEXTS_VERSION };

export const CUSTOMER_TEXTS = Object.fromEntries(Object.entries(LOCALE_FILES).map(([code, file]) => [code, file.texts])) as Record<CustomerLocale, CustomerTexts>;

export const customerTexts = (locale: CustomerLocale = BASE_LOCALE): CustomerTexts => LOCALE_FILES[locale].texts;

/** A page's words for a label the parser already wrote in the base language (a document type or a payment method): the
 * labels are one-to-one, so the code is found again from the Hebrew label. The base language is returned as is. */
export function relabel(locale: CustomerLocale, kind: "documentTypes" | "paymentMethods", hebrew: string): string {
  if (locale === BASE_LOCALE) return hebrew;
  const source = LOCALE_FILES[BASE_LOCALE].texts[kind];
  const code = Object.keys(source).find((key) => source[key] === hebrew);
  return code ? (own(LOCALE_FILES[locale].texts[kind], code) ?? hebrew) : hebrew;
}

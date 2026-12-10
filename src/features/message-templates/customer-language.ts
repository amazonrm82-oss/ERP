// HEB-07, owner (679) א: a template's preview on a customer's card shows the template in the customer's language, the way
// the system would choose it. The rule of which template goes to which customer is the database's
// (app.template_locale_ok, migration _customer_locale_strict_templates.sql, owner (678) ב): a customer who prefers English
// gets only an English template; anyone else never an English one. This file mirrors it for the screens only; the database
// judges every send.

export type TemplateLanguage = "he" | "en";

/** The language the system writes to a customer in: English only for a customer who prefers English (CON-10). */
export const customerTemplateLanguage = (preferredLocale: string | null | undefined): TemplateLanguage =>
  preferredLocale === "en" ? "en" : "he";

/** A template's language: 'en' is English, anything else (he, empty) is Hebrew. */
export const templateLanguage = (locale: string | null | undefined): TemplateLanguage => (locale === "en" ? "en" : "he");

/** = app.template_locale_ok(template locale, customer locale) (021467). */
export const templateLanguageOk = (templateLocale: string | null | undefined, customer: TemplateLanguage): boolean =>
  templateLanguage(templateLocale) === customer;

/** The templates with those in the customer's language first, each group in its own order (a person still picks any). */
export function customerLanguageFirst<T extends { locale?: string | null }>(templates: readonly T[], customer: TemplateLanguage): T[] {
  return [...templates.filter((t) => templateLanguageOk(t.locale, customer)), ...templates.filter((t) => !templateLanguageOk(t.locale, customer))];
}

type ChoosableTemplate = {
  id: string;
  name: string;
  channel: string;
  messageType: string;
  locale?: string | null;
  isActive?: boolean;
  noticeKind?: string | null;
};

/**
 * The template the system would send to this customer instead of the one picked on the settings page: a template the
 * system chooses itself (noticeKind) and is in the other language is swapped for the first active template (as listed) of
 * the same kind, channel and type in the customer's language (null = none: owner (678) ב, nothing is sent). A template a
 * person picks (no noticeKind) is shown as it is.
 */
export function systemTemplateFor<T extends ChoosableTemplate>(templates: readonly T[], picked: T, customer: TemplateLanguage): T | null {
  if (!picked.noticeKind) return picked;
  // already in the customer's language: shown as it is (switched off too, so it can still be previewed)
  if (templateLanguageOk(picked.locale, customer)) return picked;
  return (
    templates.find(
      (t) =>
        t.noticeKind === picked.noticeKind &&
        t.channel === picked.channel &&
        t.messageType === picked.messageType &&
        t.isActive !== false &&
        templateLanguageOk(t.locale, customer),
    ) ?? null
  );
}

/** The line under a card's preview when the picked template is not in the customer's language (null = it is). */
export function languageMismatchText(templateLocale: string | null | undefined, customer: TemplateLanguage): string | null {
  if (templateLanguageOk(templateLocale, customer)) return null;
  return customer === "en" ? "הלקוח מעדיף אנגלית, והתבנית הזו בעברית." : "התבנית הזו באנגלית, והלקוח לא מעדיף אנגלית.";
}

// HEB-07, owner (679) א: a template's preview on a customer's card shows the template in the customer's language, the way
// the system would choose it. The rule of which template goes to which customer is the database's
// (app.template_locale_ok, migration _customer_locale_strict_templates.sql, owner (678) ב): a customer who prefers English
// gets only an English template; anyone else never an English one. This file mirrors it for the screens only; the database
// judges every send.

export type TemplateLanguage = "he" | "en";

/** The language the system writes to a customer in: English only for a customer who prefers English (CON-10). */
export const customerTemplateLanguage = (preferredLocale: string | null | undefined): TemplateLanguage =>
  preferredLocale === "en" ? "en" : "he";

/**
 * The language of a marketing envelope (owner (684) ב): the customer's; with no customer known, Hebrew, because the composer
 * gives every customer without an English preference the Hebrew envelope, whatever the template's language.
 */
export const envelopeLanguage = (customer: TemplateLanguage | null | undefined): TemplateLanguage => customer ?? "he";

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
 * person picks (no noticeKind) is shown as it is. It looks at the picked template's channel only: owner (685) ב, a
 * chooser never moves an English customer to another channel when the one it reaches them on has no English template,
 * so the screen says "in this channel".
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

/**
 * The system templates that have an English DRAFT counterpart (app.english_notice_texts, migration
 * _customer_locale_templates.sql; a unit test reads the migration): the kinds and channels "הוספת תבנית באנגלית" offers.
 */
export const ENGLISH_SYSTEM_TEMPLATES: readonly { noticeKind: string; channel: string }[] = [
  { noticeKind: "meeting_confirm", channel: "sms" },
  { noticeKind: "meeting_confirm", channel: "email" },
  { noticeKind: "meeting_day", channel: "sms" },
  { noticeKind: "meeting_day", channel: "email" },
  { noticeKind: "meeting_hour", channel: "sms" },
  { noticeKind: "meeting_hour", channel: "email" },
  { noticeKind: "meeting_moved", channel: "sms" },
  { noticeKind: "meeting_moved", channel: "email" },
  { noticeKind: "punch_card_low", channel: "sms" },
  { noticeKind: "punch_card_expiry", channel: "sms" },
  { noticeKind: "signature_reminder", channel: "sms" },
  { noticeKind: "signature_reminder", channel: "email" },
  { noticeKind: "collection_reminder", channel: "sms" },
  { noticeKind: "collection_reminder", channel: "email" },
  { noticeKind: "review_request", channel: "sms" },
  { noticeKind: "review_request", channel: "email" },
  { noticeKind: "quote_reminder", channel: "email" },
  { noticeKind: "quote_reminder", channel: "sms" },
  { noticeKind: "document_link", channel: "email" },
  { noticeKind: "document_link", channel: "sms" },
  { noticeKind: "instant_reply_open", channel: "sms" },
  { noticeKind: "instant_reply_closed", channel: "sms" },
  { noticeKind: "instant_reply_open", channel: "email" },
  { noticeKind: "instant_reply_closed", channel: "email" },
  { noticeKind: "recurring_card_update", channel: "sms" },
  { noticeKind: "recurring_card_update", channel: "email" },
  { noticeKind: "consent_confirmation", channel: "sms" },
  { noticeKind: "consent_confirmation", channel: "email" },
  { noticeKind: "deposit_reminder", channel: "sms" },
  { noticeKind: "deposit_reminder", channel: "email" },
  { noticeKind: "nps_survey", channel: "sms" },
  { noticeKind: "nps_survey", channel: "email" },
  { noticeKind: "ticket_survey", channel: "sms" },
  { noticeKind: "ticket_survey", channel: "email" },
];

/**
 * Review 1: a Hebrew system template whose English counterpart the business does not hold (active or not) and could add
 * back with public.english_template_restore. Only the first Hebrew template of a kind and channel offers it.
 */
export function offersEnglishRestore<T extends { id: string; channel: string; locale?: string | null; noticeKind?: string | null }>(
  templates: readonly T[],
  template: T,
): boolean {
  const kind = template.noticeKind;
  if (!kind || templateLanguage(template.locale) === "en") return false;
  if (!ENGLISH_SYSTEM_TEMPLATES.some((e) => e.noticeKind === kind && e.channel === template.channel)) return false;
  const sameKind = templates.filter((t) => t.noticeKind === kind && t.channel === template.channel);
  if (sameKind.some((t) => templateLanguage(t.locale) === "en")) return false;
  return sameKind.find((t) => templateLanguage(t.locale) === "he")?.id === template.id;
}

/** The line under a card's preview when the picked template is not in the customer's language (null = it is). */
export function languageMismatchText(templateLocale: string | null | undefined, customer: TemplateLanguage): string | null {
  if (templateLanguageOk(templateLocale, customer)) return null;
  return customer === "en" ? "הלקוח מעדיף אנגלית, והתבנית הזו בעברית." : "התבנית הזו באנגלית, והלקוח לא מעדיף אנגלית.";
}

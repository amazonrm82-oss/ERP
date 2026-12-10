import { CUSTOMER_LOCALES, languageHref, localeFile, type CustomerLocale } from "../locale";
import { customerTexts } from "../texts";

/**
 * HEB-07, owner (673) ב: the switch between the languages at the top of a customer page (quote, order, signature,
 * statement, accounting document, booking link). Each language is named in its own language (its file's `name`). The
 * visitor's choice is the address only (?lang); it writes nothing and keeps no cookie or storage. Legal texts keep today's
 * rule (HebrewPart: the binding Hebrew wording stays, with a draft translation under it). Not printed.
 */
export function LanguageSwitch({
  locale,
  path,
  query,
}: {
  locale: CustomerLocale;
  path: string;
  query: Record<string, string | string[] | undefined>;
}) {
  return (
    <nav aria-label={customerTexts(locale).common.languageNav} className="flex justify-end gap-4 text-sm print:hidden">
      {CUSTOMER_LOCALES.map((lang) => {
        const file = localeFile(lang);
        return lang === locale ? (
          <span key={lang} lang={lang} dir={file.dir} aria-current="true" className="py-1 font-semibold text-ink">
            {file.name}
          </span>
        ) : (
          <a
            key={lang}
            href={languageHref(path, query, lang)}
            lang={lang}
            hrefLang={lang}
            dir={file.dir}
            rel="nofollow"
            className="py-1 font-medium text-accent-strong underline underline-offset-4 hover:no-underline"
          >
            {file.name}
          </a>
        );
      })}
    </nav>
  );
}

import { languageHref, type CustomerLocale } from "../locale";
import { customerTexts } from "../texts";

// Each language is named in its own language (the usual way, so a reader of either finds theirs)
const LANGUAGE_NAMES: Record<CustomerLocale, { name: string; dir: "rtl" | "ltr" }> = {
  he: { name: "עברית", dir: "rtl" },
  en: { name: "English", dir: "ltr" },
};

/**
 * HEB-07, owner (673) ב: the switch between Hebrew and English at the top of a customer page (quote, order, signature,
 * statement, accounting document, booking link). The visitor's choice is the address only (?lang); it writes nothing and
 * keeps no cookie or storage. Legal texts keep today's rule (HebrewPart: the binding Hebrew wording stays). Not printed.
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
      {(["he", "en"] as const).map((lang) =>
        lang === locale ? (
          <span key={lang} lang={lang} dir={LANGUAGE_NAMES[lang].dir} aria-current="true" className="py-1 font-semibold text-ink">
            {LANGUAGE_NAMES[lang].name}
          </span>
        ) : (
          <a
            key={lang}
            href={languageHref(path, query, lang)}
            lang={lang}
            hrefLang={lang}
            dir={LANGUAGE_NAMES[lang].dir}
            rel="nofollow"
            className="py-1 font-medium text-accent-strong underline underline-offset-4 hover:no-underline"
          >
            {LANGUAGE_NAMES[lang].name}
          </a>
        ),
      )}
    </nav>
  );
}

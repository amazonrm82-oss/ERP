import { readFileSync } from "node:fs";
import { join } from "node:path";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { LanguageSwitch } from "@/features/customer-locale/components/language-switch";
import { HebrewPart, LegalTranslation, LocaleRoot } from "@/features/customer-locale/components/locale-root";
import { LocalePrivacyNotice } from "@/features/customer-locale/components/privacy-notice";
import { LOCALE_FILES } from "@/features/customer-locale/locales";
import { answeredLocale, customerFormat, languageHref, localReply, own, resolveCustomerLocale, typedDir } from "@/features/customer-locale/locale";
import { CUSTOMER_TEXTS, EN_TEXTS_VERSION, relabel } from "@/features/customer-locale/texts";
import { formatDate, formatMoney } from "@/lib/format";

// HEB-07 (owner's answer (533) ב): the customer pages in Hebrew or English only.

type Shape = string | { [key: string]: Shape };

/** The structure of a dictionary: every key, and for a value its kind (a function's arity, a string, null). */
function shape(value: unknown): Shape {
  if (typeof value === "function") return `function/${value.length}`;
  if (value === null) return "nullable";
  if (typeof value === "object") {
    const out: { [key: string]: Shape } = {};
    for (const key of Object.keys(value as object).sort()) out[key] = shape((value as Record<string, unknown>)[key]);
    return out;
  }
  return typeof value;
}

/** Every string an English dictionary holds (functions called with sample arguments). */
function strings(value: unknown, path = ""): [string, string][] {
  if (typeof value === "string") return [[path, value]];
  if (typeof value === "function") {
    const args = Array.from({ length: value.length }, () => "X");
    return strings((value as (...a: unknown[]) => unknown)(...args), path);
  }
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => strings(v, `${path}.${k}`));
  }
  return [];
}

describe("customer page dictionaries", () => {
  it("every key of the Hebrew dictionary exists in the English one, of the same kind, and the other way round", () => {
    const he = shape(CUSTOMER_TEXTS.he) as Record<string, Shape>;
    const en = shape(CUSTOMER_TEXTS.en) as Record<string, Shape>;
    // a null Hebrew entry means "nothing on a Hebrew page" (the route's own message, no translation note); English fills it
    const walk = (a: Shape, b: Shape, path: string) => {
      if (a === "nullable") {
        expect(b, path).toBeDefined();
        return;
      }
      if (typeof a === "string" || typeof b === "string") {
        // a label map keyed by code (document types, payment methods, weekdays) only needs the same keys
        expect(b, path).toEqual(a);
        return;
      }
      expect(Object.keys(b).sort(), path).toEqual(Object.keys(a).sort());
      for (const key of Object.keys(a)) walk(a[key], b[key], `${path}.${key}`);
    };
    walk(he, en, "");
  });

  it("the English dictionary holds no Hebrew letters and is marked as a draft", () => {
    const hebrew = strings(CUSTOMER_TEXTS.en).filter(([, text]) => /[֐-׿]/.test(text));
    expect(hebrew).toEqual([]);
    expect(EN_TEXTS_VERSION).toMatch(/draft/);
  });

  it("every reply the English pages map has the fallback key", () => {
    const en = CUSTOMER_TEXTS.en as unknown as Record<string, Record<string, unknown>>;
    for (const [section, key] of [
      ["decision", "replies"],
      ["decision", "questionReplies"],
      ["sign", "replies"],
      ["booking", "replies"],
      ["prefs", "replies"],
    ] as const) {
      const map = en[section]?.[key] as Record<string, string> | null | undefined;
      if (!map) continue;
      expect(Object.keys(map), `${section}.${key}`).toContain(section === "booking" ? "invalid" : "failed");
    }
  });
});

describe("the booking routes' replies", () => {
  it("every reply code of the booking routes has English words", () => {
    const source = readFileSync(join(process.cwd(), "src/features/booking/public-server.ts"), "utf8");
    const block = /const MESSAGES = \{([\s\S]*?)\} as const;/.exec(source)?.[1] ?? "";
    const codes = [...block.matchAll(/^\s+(\w+):/gm)].map((m) => m[1]);
    expect(codes.length).toBeGreaterThan(5);
    const en = CUSTOMER_TEXTS.en.booking.replies as Record<string, string>;
    for (const code of codes) expect(Object.hasOwn(en, code), code).toBe(true);
    // and every refusal names its code
    expect(source).not.toMatch(/\{ ok: false, message: MESSAGES\./);
  });
});

describe("the page's language", () => {
  it("?lang wins, then the customer's language, then the browser's (only English), else Hebrew", () => {
    expect(resolveCustomerLocale({ override: "en", answered: "he" })).toBe("en");
    expect(resolveCustomerLocale({ override: "he", answered: "en" })).toBe("he");
    expect(resolveCustomerLocale({ override: ["en", "he"] })).toBe("en");
    expect(resolveCustomerLocale({ override: "ar", answered: "en" })).toBe("en");
    expect(resolveCustomerLocale({ answered: "en" })).toBe("en");
    expect(resolveCustomerLocale({ answered: "ar" })).toBe("he");
    expect(resolveCustomerLocale({ answered: "ru", acceptLanguage: "ru" })).toBe("he");
    expect(resolveCustomerLocale({})).toBe("he");
  });

  it("Accept-Language counts only when its most wanted language is English", () => {
    expect(resolveCustomerLocale({ acceptLanguage: "en-US,en;q=0.9" })).toBe("en");
    expect(resolveCustomerLocale({ acceptLanguage: "he-IL,he;q=0.9,en;q=0.8" })).toBe("he");
    expect(resolveCustomerLocale({ acceptLanguage: "ar;q=0.5,en-GB;q=0.9" })).toBe("en");
    expect(resolveCustomerLocale({ acceptLanguage: "fr,en;q=0.9" })).toBe("he");
    expect(resolveCustomerLocale({ acceptLanguage: "en;q=0,he" })).toBe("he");
    expect(resolveCustomerLocale({ acceptLanguage: "<script>,en" })).toBe("en");
    expect(resolveCustomerLocale({ acceptLanguage: "" })).toBe("he");
  });

  it("takes only he or en from a page function's answer", () => {
    expect(answeredLocale({ locale: "en" })).toEqual({ locale: "en" });
    expect(answeredLocale({ locale: "he" })).toEqual({ locale: "he" });
    expect(answeredLocale({ locale: "ar" })).toEqual({});
    expect(answeredLocale({})).toEqual({});
    expect(answeredLocale(null)).toEqual({});
    expect(answeredLocale(["en"])).toEqual({});
  });

  it("maps a route's answer to English and keeps the route's own message on a Hebrew page", () => {
    expect(localReply(null, "closed", "נסגר")).toBe("נסגר");
    expect(localReply({ closed: "Closed", failed: "Failed" }, "closed", "נסגר")).toBe("Closed");
    expect(localReply({ closed: "Closed", failed: "Failed" }, "unknown", "נסגר")).toBe("Failed");
    expect(localReply({ closed: "Closed" }, undefined, "נסגר")).toBe("נסגר");
    // a status that names an inherited property never reads it
    expect(localReply({ closed: "Closed" }, "constructor", "נסגר")).toBe("נסגר");
    expect(localReply({ closed: "Closed" }, "__proto__", "נסגר")).toBe("נסגר");
    expect(own({ a: 1 }, "toString")).toBeUndefined();
    expect(own({ a: 1 }, "a")).toBe(1);
    expect(own({ a: 1 }, null)).toBeUndefined();
    expect(CUSTOMER_TEXTS.en.booking.format("constructor")).toBe("");
    expect(CUSTOMER_TEXTS.en.orderPage.status("toString" as never)).toBe("Order status: toString.");
  });
});

describe("formatting and labels", () => {
  it("Hebrew formats exactly as the app does", () => {
    const he = customerFormat("he");
    expect(he.money(123456)).toBe(formatMoney(123456));
    expect(he.date("2026-12-09")).toBe(formatDate("2026-12-09"));
  });

  it("English formats money and dates in en-IL", () => {
    const en = customerFormat("en");
    expect(en.money(123456)).toMatch(/1,234\.56/);
    expect(en.money(123456)).not.toMatch(/[֐-׿]/);
    expect(en.longDay("2026-12-09")).toMatch(/December/);
  });

  it("relabels a Hebrew document type or payment method and leaves an unknown one as it is", () => {
    const he = CUSTOMER_TEXTS.he;
    expect(relabel("he", "documentTypes", he.documentTypes.receipt)).toBe(he.documentTypes.receipt);
    expect(relabel("en", "documentTypes", he.documentTypes.receipt)).toBe("Receipt");
    expect(relabel("en", "paymentMethods", "משהו אחר לגמרי")).toBe("משהו אחר לגמרי");
  });
});

describe("the page's root", () => {
  it("adds nothing on a Hebrew page and lang/dir on an English one", () => {
    const main = createElement("main", null, "x");
    expect(renderToStaticMarkup(LocaleRoot({ locale: "he", children: main }))).toBe("<main>x</main>");
    expect(renderToStaticMarkup(LocaleRoot({ locale: "en", children: main }))).toBe(
      '<div lang="en" dir="ltr"><main>x</main></div>',
    );
    // a Hebrew part of an English page (legal wording, the privacy notice) says it is Hebrew, right to left
    const notice = createElement("p", null, "הודעה");
    expect(renderToStaticMarkup(HebrewPart({ locale: "he", children: notice }))).toBe("<p>הודעה</p>");
    expect(renderToStaticMarkup(HebrewPart({ locale: "en", children: notice }))).toBe('<div lang="he" dir="rtl"><p>הודעה</p></div>');
    // what the business typed: "auto" only on an English page, no attribute on a Hebrew one
    expect(typedDir("en")).toBe("auto");
    expect(typedDir("he")).toBeUndefined();
    expect(renderToStaticMarkup(createElement("p", { dir: typedDir("he") }, "x"))).toBe("<p>x</p>");
    expect(renderToStaticMarkup(createElement(LegalTranslation, { locale: "he" }, "x"))).toBe("");
  });
});

// owner (673) ב: the switch between Hebrew and English on the customer pages (the address only, no cookie or storage)
describe("the language switch", () => {
  it("keeps the page's other parameters and replaces only lang", () => {
    expect(languageHref("/f/quote/abc", {}, "en")).toBe("/f/quote/abc?lang=en");
    expect(languageHref("/f/book/manage/abc", { from: "2026-12-14", lang: "en", at: "2026-12-14T09:00:00Z" }, "he")).toBe(
      "/f/book/manage/abc?from=2026-12-14&at=2026-12-14T09%3A00%3A00Z&lang=he",
    );
    // a repeated parameter is dropped, never passed on as an array
    expect(languageHref("/f/doc/abc", { from: ["a", "b"], x: undefined }, "en")).toBe("/f/doc/abc?lang=en");
  });

  it("links to the other language and marks the current one, both in their own language", () => {
    const he = renderToStaticMarkup(createElement(LanguageSwitch, { locale: "he", path: "/f/quote/abc", query: { lang: "he" } }));
    expect(he).toContain('aria-label="שפת הדף"');
    expect(he).toContain('<span lang="he" dir="rtl" aria-current="true"');
    expect(he).toContain('href="/f/quote/abc?lang=en"');
    expect(he).toContain('hrefLang="en"');
    expect(he).not.toContain("?lang=he");
    const en = renderToStaticMarkup(createElement(LanguageSwitch, { locale: "en", path: "/f/quote/abc", query: { lang: "en" } }));
    expect(en).toContain('aria-label="Page language"');
    expect(en).toContain('href="/f/quote/abc?lang=he"');
    expect(en).toContain('<span lang="en" dir="ltr" aria-current="true"');
    // never printed
    expect(en).toContain("print:hidden");
  });

  it("every customer page with a language shows it (quote, order, signature, statement, document, booking page and link)", () => {
    for (const page of ["quote", "order", "sign", "statement", "doc", "book", "book/manage"]) {
      const source = readFileSync(join(process.cwd(), `src/app/f/${page}/[token]/page.tsx`), "utf8");
      expect(source, page).toContain("<LanguageSwitch locale={locale}");
      // the page honours the switch's choice over the customer's stored language
      expect(source, page).toMatch(/resolveCustomerLocale\(\{ override: (lang|query\.lang)/);
      // no cookie is written on a customer page
      expect(source, page).not.toMatch(/cookies\(\)/);
    }
  });
});

// owner (682) ב: a language is one translation file (src/features/customer-locale/locales), listed once in the registry
describe("the language files", () => {
  it("every file is listed under its own code, names itself, and only Hebrew and English exist for now", () => {
    expect(Object.keys(LOCALE_FILES).sort()).toEqual(["en", "he"]);
    for (const [code, file] of Object.entries(LOCALE_FILES)) {
      expect(file.code).toBe(code);
      expect(file.name.length).toBeGreaterThan(0);
      expect(["rtl", "ltr"]).toContain(file.dir);
      expect(file.tag.startsWith(code)).toBe(true);
      expect(file.texts).toBe(CUSTOMER_TEXTS[code as keyof typeof CUSTOMER_TEXTS]);
    }
    // the base language carries no draft marker; every other file does
    expect(LOCALE_FILES.he.version).toBeNull();
    expect(LOCALE_FILES.en.version).toBe(EN_TEXTS_VERSION);
  });

  it("every file has every key of the base file, of the same kind (a new file that misses one fails here)", () => {
    const base = shape(LOCALE_FILES.he.texts) as Record<string, Shape>;
    const walk = (a: Shape, b: Shape, path: string) => {
      if (a === "nullable") return expect(b, path).toBeDefined();
      if (typeof a === "string" || typeof b === "string") return expect(b, path).toEqual(a);
      expect(Object.keys(b).sort(), path).toEqual(Object.keys(a).sort());
      for (const key of Object.keys(a)) walk(a[key], b[key], `${path}.${key}`);
    };
    for (const [code, file] of Object.entries(LOCALE_FILES)) walk(base, shape(file.texts), code);
    // and the formats
    for (const file of Object.values(LOCALE_FILES)) {
      expect(Object.keys(file.format).sort()).toEqual(Object.keys(LOCALE_FILES.he.format).sort());
    }
  });

  it("the language switch lists every file, each in its own name", () => {
    const html = renderToStaticMarkup(createElement(LanguageSwitch, { locale: "he", path: "/f/quote/abc", query: {} }));
    for (const file of Object.values(LOCALE_FILES)) expect(html).toContain(file.name);
  });
});

// owner (680) ב: on an English page the legal wordings stay in Hebrew (what is agreed to and recorded) with a draft
// translation under them and a line that the Hebrew wording is the binding one
describe("legal wordings on an English page", () => {
  it("a translation is marked as a draft and followed by the binding line; nothing on a Hebrew page", () => {
    const en = renderToStaticMarkup(createElement(LegalTranslation, { locale: "en" }, CUSTOMER_TEXTS.en.sign.wordingTranslation));
    expect(en).toContain("Translation (draft):");
    expect(en).toContain("The Hebrew wording is the binding version.");
    expect(en).toContain('lang="en"');
    expect(en).toContain("I have read the document and I approve its content.");
    expect(renderToStaticMarkup(createElement(LegalTranslation, { locale: "he" }, "anything"))).toBe("");
    expect(CUSTOMER_TEXTS.he.legal.draftLabel).toBeNull();
    expect(CUSTOMER_TEXTS.he.legal.binding).toBeNull();
  });

  it("the translations hold only the translation (the label and the binding line come from the dictionary)", () => {
    for (const text of [CUSTOMER_TEXTS.en.decision.wordingTranslation, CUSTOMER_TEXTS.en.decision.orderWordingTranslation, CUSTOMER_TEXTS.en.sign.wordingTranslation]) {
      expect(text).toBeTruthy();
      expect(text).not.toMatch(/translation|draft|Hebrew/i);
    }
  });

  it("the privacy notice: the Hebrew notice unchanged, then its draft translation with the business's contacts left to right", () => {
    const contact = { business: "סטודיו נועה", email: "noa@example.com", phone: "03-5551234" };
    const he = renderToStaticMarkup(createElement(LocalePrivacyNotice, { locale: "he", contact }));
    expect(he).not.toContain("Translation");
    const en = renderToStaticMarkup(createElement(LocalePrivacyNotice, { locale: "en", contact }));
    // the Hebrew notice, marked as Hebrew, comes first and is the same as on a Hebrew page
    expect(en.startsWith(`<div lang="he" dir="rtl">${he}</div>`)).toBe(true);
    expect(en).toContain("Translation (draft):");
    expect(en).toContain("The Hebrew wording is the binding version.");
    expect(en).toContain("the business סטודיו נועה");
    expect(en).toContain('<bdi dir="ltr">noa@example.com</bdi>');
    // print:hidden of the notice goes to its translation too
    const hidden = renderToStaticMarkup(createElement(LocalePrivacyNotice, { locale: "en", contact, className: "text-sm print:hidden" }));
    expect(hidden).toMatch(/data-legal-translation=""/);
    expect(hidden.match(/print:hidden/g)?.length).toBe(2);
  });
});

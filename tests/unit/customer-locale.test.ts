import { readFileSync } from "node:fs";
import { join } from "node:path";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { LanguageSwitch } from "@/features/customer-locale/components/language-switch";
import { HebrewOnlyNote, HebrewPart, LocaleRoot } from "@/features/customer-locale/components/locale-root";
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
    expect(renderToStaticMarkup(createElement(HebrewOnlyNote, { text: null }))).toBe("");
    expect(renderToStaticMarkup(createElement(HebrewOnlyNote, { text: "In Hebrew only" }))).toBe('<p lang="en">In Hebrew only</p>');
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

import type { CustomerTexts } from "./he";

// HEB-07, owner (682) ב: one language of the customer pages and the customer's PDFs is ONE file in this folder, of the
// shape below: its code, its name in its own language, its direction, its BCP 47 tag, the version of its wording, its
// number and date formats, and every fixed word (CustomerTexts is the Hebrew file's shape, so TypeScript refuses a file
// that misses a key; tests/unit/customer-locale.test.ts checks the same at run time). The file is then named once in
// ./index.ts. What a business typed is never translated.

/** Formatters for one language. */
export type CustomerFormat = {
  money: (agorot: number | null | undefined) => string;
  number: (value: number) => string;
  date: (iso: string | null | undefined) => string;
  dateTime: (iso: string | null | undefined) => string;
  /** a long day ("Tuesday, 20 October 2026") of a local date YYYY-MM-DD */
  longDay: (day: string) => string;
  /** a percent from basis points, up to two decimals */
  rate: (bp: number) => string;
};

export type CustomerLocaleFile = {
  /** the code a page function answers ('he', 'en') */
  code: string;
  /** the language's name in itself, for the switch at the top of a page */
  name: string;
  dir: "rtl" | "ltr";
  /** the lang attribute and the Intl tag */
  tag: string;
  /** the version of this file's wording: null for the base language (its texts ARE the product's), else a DRAFT marker */
  version: string | null;
  format: CustomerFormat;
  texts: CustomerTexts;
};

export type { CustomerTexts };

/** "DD", "MM", "YYYY", "HH", "MM" of a moment in a zone, from Intl parts (the same digits in every language). */
export function momentParts(at: Date, timeZone: string): { day: string; month: string; year: string; hour: string; minute: string } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return { day: part("day"), month: part("month"), year: part("year"), hour: part("hour"), minute: part("minute") };
}

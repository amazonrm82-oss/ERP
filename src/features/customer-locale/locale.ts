import { BASE_LOCALE, LOCALE_FILES } from "./locales";
import type { CustomerFormat, CustomerLocaleFile } from "./locales/types";
import { own } from "./own";

// HEB-07 (owner's answer (533) ב): the language of the pages a customer sees (quote, order, signature, booking, statement,
// accounting document) and of the PDFs made for them (owner (681) ב). The languages are the files of ./locales (owner (682)
// ב: adding one is adding its file); today Hebrew and English. Every other preferred language (CON-10: ar, ru, am, fr, es)
// falls back to Hebrew. Separate from the staff's own language (USR-14).

export type CustomerLocale = keyof typeof LOCALE_FILES;
export type { CustomerFormat };
export { own, BASE_LOCALE };

export const CUSTOMER_LOCALES = Object.keys(LOCALE_FILES) as CustomerLocale[];

export const isCustomerLocale = (value: unknown): value is CustomerLocale => typeof value === "string" && Object.hasOwn(LOCALE_FILES, value);

/** A language's file (code, name, direction, tag, version, formats, texts). */
export const localeFile = (locale: CustomerLocale = BASE_LOCALE): CustomerLocaleFile => LOCALE_FILES[locale];

/** The page's language: a ?lang= override, else the customer's language as the page function answered it, else, for a
 * page with no known customer (the booking page), the browser's language when it is one of ours; else Hebrew. */
export function resolveCustomerLocale({
  override,
  answered,
  acceptLanguage,
}: {
  override?: string | string[] | null;
  answered?: unknown;
  acceptLanguage?: string | null;
}): CustomerLocale {
  const asked = Array.isArray(override) ? override[0] : override;
  if (isCustomerLocale(asked)) return asked;
  if (isCustomerLocale(answered)) return answered;
  const browser = acceptLanguage ? firstLanguage(acceptLanguage) : null;
  if (isCustomerLocale(browser)) return browser;
  return BASE_LOCALE;
}

/**
 * Owner (673) ב: the address of the same page in the other language, for the switch at the top of a customer page. The
 * visitor's choice lives only in the address (?lang=<code>): nothing is written to the database, and no cookie or storage
 * is used (customer pages stay cookieless). Every other parameter the page was opened with (a booking link's week, `from`)
 * is kept as it was; a parameter repeated or not a plain string is dropped.
 */
export function languageHref(path: string, query: Record<string, string | string[] | undefined>, lang: CustomerLocale): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (key === "lang" || typeof value !== "string") continue;
    params.set(key, value);
  }
  params.set("lang", lang);
  return `${path}?${params.toString()}`;
}

/** "?lang=<code>" for a link that should keep a page's language, or "" on the base language. */
export const langQuery = (locale: CustomerLocale): string => (locale === BASE_LOCALE ? "" : `?lang=${locale}`);

/** The browser's most wanted language, by its q weights (the first listed on a tie), reduced to its two letters. */
function firstLanguage(header: string): string | null {
  let best: { tag: string; q: number } | null = null;
  for (const part of header.slice(0, 500).split(",")) {
    const [rawTag, ...params] = part.trim().split(";");
    const tag = rawTag.trim().toLowerCase();
    if (!/^[a-z]{1,8}(-[a-z0-9]{1,8})*$|^\*$/.test(tag)) continue;
    const qParam = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
    const q = qParam ? Number(qParam.slice(2)) : 1;
    if (!Number.isFinite(q) || q <= 0) continue;
    if (!best || q > best.q) best = { tag, q };
  }
  return best ? best.tag.slice(0, 2) : null;
}

/** HEB-07: the direction of text the business typed (a title, a line name, notes, terms): on a page in another language
 * than the base the browser decides by the text itself ("auto"); on a base-language page nothing is added. */
export const typedDir = (locale: CustomerLocale): "auto" | undefined => (locale === BASE_LOCALE ? undefined : "auto");

/** The page's direction and its lang attribute. */
export const localeDir = (locale: CustomerLocale): "rtl" | "ltr" => LOCALE_FILES[locale].dir;
export const localeTag = (locale: CustomerLocale): string => LOCALE_FILES[locale].tag;

/** Formatters for one language. Hebrew is exactly src/lib/format.ts (so a Hebrew page is byte for byte as before). */
export const customerFormat = (locale: CustomerLocale = BASE_LOCALE): CustomerFormat => LOCALE_FILES[locale].format;

/** The answer of a route by its status in the page's language; Hebrew (no map) keeps the route's own message. */
export function localReply(map: Record<string, string> | null, status: string | undefined, message: string, fallback = "failed"): string {
  if (!map) return message;
  return own(map, status) || own(map, fallback) || message;
}

/** `{ locale }` when a page function's answer carries one we have a file for, else nothing (an older answer, the staff view). */
export function answeredLocale(raw: unknown): { locale?: CustomerLocale } {
  const value = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as { locale?: unknown }).locale : undefined;
  return isCustomerLocale(value) ? { locale: value } : {};
}

import { longDay } from "@/lib/calendar-grid";
import { formatDate, formatDateTime, formatMoney, formatNumber } from "@/lib/format";
import { TIME_ZONE } from "@/lib/app";

// HEB-07 (owner's answer (533) ב): the language of the pages a customer sees (quote, order, signature, booking, statement,
// accounting document). Hebrew and English only until a translator writes the others; every other preferred language
// (CON-10: ar, ru, am, fr, es) falls back to Hebrew. Separate from the staff's own language (USR-14).

export const CUSTOMER_LOCALES = ["he", "en"] as const;
export type CustomerLocale = (typeof CUSTOMER_LOCALES)[number];

export const isCustomerLocale = (value: unknown): value is CustomerLocale => value === "he" || value === "en";

/** The page's language: a ?lang=he|en override, else the customer's language as the page function answered it ('en' only
 * when the customer prefers English), else, for a page with no known customer (the booking page), the browser's language
 * when it starts with English; else Hebrew. */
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
  if (acceptLanguage && firstLanguage(acceptLanguage) === "en") return "en";
  return "he";
}

/**
 * Owner (673) ב: the address of the same page in the other language, for the switch at the top of a customer page. The
 * visitor's choice lives only in the address (?lang=he|en): nothing is written to the database, and no cookie or storage is
 * used (customer pages stay cookieless). Every other parameter the page was opened with (a booking link's week, `from`) is
 * kept as it was; a parameter repeated or not a plain string is dropped.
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

/** HEB-07: the direction of text the business typed (a title, a line name, notes, terms): on an English page the browser
 * decides by the text itself ("auto"); on a Hebrew page nothing is added, so the page renders as before. */
export const typedDir = (locale: CustomerLocale): "auto" | undefined => (locale === "en" ? "auto" : undefined);

/** The page's direction and its lang attribute. */
export const localeDir = (locale: CustomerLocale): "rtl" | "ltr" => (locale === "en" ? "ltr" : "rtl");
export const localeTag = (locale: CustomerLocale): string => (locale === "en" ? "en-IL" : "he-IL");

const enMoney = new Intl.NumberFormat("en-IL", { style: "currency", currency: "ILS" });
const enMoneyWhole = new Intl.NumberFormat("en-IL", { style: "currency", currency: "ILS", maximumFractionDigits: 0 });
const enNumber = new Intl.NumberFormat("en-IL");
const enDate = new Intl.DateTimeFormat("en-IL", { dateStyle: "medium", timeZone: TIME_ZONE });
const enDateTime = new Intl.DateTimeFormat("en-IL", { dateStyle: "medium", timeStyle: "short", timeZone: TIME_ZONE });

/** Formatters for one language. Hebrew is exactly src/lib/format.ts (so a Hebrew page is byte for byte as before). */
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

const HE_FORMAT: CustomerFormat = {
  money: formatMoney,
  number: formatNumber,
  date: formatDate,
  dateTime: formatDateTime,
  longDay,
  rate: (bp) => `${(bp / 100).toLocaleString("he-IL", { maximumFractionDigits: 2 })}%`,
};

const EN_FORMAT: CustomerFormat = {
  money: (agorot) => {
    const value = (agorot ?? 0) / 100;
    return Number.isInteger(value) ? enMoneyWhole.format(value) : enMoney.format(value);
  },
  number: (value) => enNumber.format(value),
  date: (iso) => {
    if (!iso) return "";
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? "" : enDate.format(date);
  },
  dateTime: (iso) => {
    if (!iso) return "";
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? "" : enDateTime.format(date);
  },
  longDay: (day) =>
    new Intl.DateTimeFormat("en-IL", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`)),
  rate: (bp) => `${(bp / 100).toLocaleString("en-IL", { maximumFractionDigits: 2 })}%`,
};

export const customerFormat = (locale: CustomerLocale = "he"): CustomerFormat => (locale === "en" ? EN_FORMAT : HE_FORMAT);

/** A map's own entry for a key that came from outside (a route's status, a stored code): never an inherited property. */
export function own<T>(map: Record<string, T>, key: string | null | undefined): T | undefined {
  return key != null && Object.hasOwn(map, key) ? map[key] : undefined;
}

/** The answer of a route by its status in the page's language; Hebrew (no map) keeps the route's own message. */
export function localReply(map: Record<string, string> | null, status: string | undefined, message: string, fallback = "failed"): string {
  if (!map) return message;
  return own(map, status) || own(map, fallback) || message;
}

/** `{ locale }` when a page function's answer carries one ('he' or 'en'), else nothing (an older answer, or the staff view). */
export function answeredLocale(raw: unknown): { locale?: CustomerLocale } {
  const value = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as { locale?: unknown }).locale : undefined;
  return isCustomerLocale(value) ? { locale: value } : {};
}

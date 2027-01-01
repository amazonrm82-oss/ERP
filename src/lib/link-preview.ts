import type { Metadata } from "next";

// WAB-05: the preview a messaging app (WhatsApp, Telegram, Facebook, ...) draws for a link to a customer page: the
// business's name and logo and what the page is, nothing else. Every builder here takes only the business's public
// display fields, never the customer's name, a price, a number or a time, so a preview cannot carry them.
//
// The image is the business's logo from the public bucket (FLD-04), or none: the app's own share image is not a neutral
// default for a business's page (a business whose plan removes the "נבנה ב-Mexuz" line should not show Mexuz either).

export const PREVIEW_TITLE_MAX = 70;
export const PREVIEW_DESCRIPTION_MAX = 160;

/** One line, collapsed spaces, cut at a word boundary with "…" when longer than `max` code points. */
export function previewText(value: string | null | undefined, max: number): string {
  const text = (value ?? "").replace(/\s+/g, " ").trim();
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  const cut = chars.slice(0, max - 1).join("");
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

export type LinkPreview = {
  /** the preview's title: what the page is, with the business's name when known */
  title: string;
  description: string;
  /** the business's display name (og:site_name), or null on a generic preview */
  business: string | null;
  /** the business's logo, an absolute public URL, or null */
  logoUrl: string | null;
};

type PageOptions = {
  /** QUO-14: quote and order pages never send their secret address in a Referer header */
  referrer?: Metadata["referrer"];
  /** generic previews keep the root title template ("… | Mexuz"); a business's page does not */
  absoluteTitle?: boolean;
  /** HEB-07: the customer's language ("en" for a customer who prefers English); Hebrew when not given */
  locale?: PreviewLocale;
};

export type PreviewLocale = "he" | "en";

/** Next metadata for a customer page: title, description, Open Graph and Twitter card, never indexed. */
export function linkPreviewMetadata(preview: LinkPreview, options: PageOptions = {}): Metadata {
  const title = previewText(preview.title, PREVIEW_TITLE_MAX);
  const description = previewText(preview.description, PREVIEW_DESCRIPTION_MAX);
  const business = preview.business ? previewText(preview.business, PREVIEW_TITLE_MAX) : null;
  const en = options.locale === "en";
  const alt = en ? (business ? `${business} logo` : "Business logo") : business ? `הלוגו של ${business}` : "לוגו העסק";
  const images = preview.logoUrl ? [{ url: preview.logoUrl, alt }] : [];
  return {
    title: options.absoluteTitle ? { absolute: title } : title,
    description,
    robots: { index: false, follow: false },
    ...(options.referrer ? { referrer: options.referrer } : {}),
    openGraph: {
      type: "website",
      locale: en ? "en_US" : "he_IL",
      title,
      description,
      ...(business ? { siteName: business } : {}),
      // an explicit empty list: no image, rather than the app's own share image
      images,
    },
    twitter: { card: "summary", title, description, images },
  };
}

/** The preview of a page whose business is not known (not found, closed, too many views): what the page is, no more. */
export function genericPreview(what: string, description: string, locale: PreviewLocale = "he"): Metadata {
  return linkPreviewMetadata({ title: what, description, business: null, logoUrl: null }, { locale });
}

/** A business's page: "<what> <joiner> <business>", e.g. "הצעת מחיר מאת <עסק>". */
export function businessPreview(
  input: { what: string; joiner: string; business: string; logoUrl: string | null; description: string; siteName?: string },
  options: Omit<PageOptions, "absoluteTitle"> = {},
): Metadata {
  const business = input.business.trim();
  const title = business ? `${input.what} ${input.joiner} ${business}` : input.what;
  const siteName = (input.siteName ?? business).trim();
  return linkPreviewMetadata(
    { title, description: input.description, business: siteName || null, logoUrl: input.logoUrl },
    { ...options, absoluteTitle: business !== "" },
  );
}

// The texts of each page (Hebrew, short; none names the customer or says anything about their deal) -----------------

export const PREVIEW_TEXTS = {
  form: { what: "טופס פנייה", joiner: "של", description: "משאירים פרטים בקישור, והעסק חוזר אליכם. בלי הרשמה ובלי אפליקציה." },
  quote: { what: "הצעת מחיר", joiner: "מאת", description: "צפייה בהצעת המחיר בקישור, בלי הרשמה ובלי אפליקציה." },
  order: { what: "אישור הזמנה", joiner: "מאת", description: "צפייה בפרטי ההזמנה בקישור, בלי הרשמה ובלי אפליקציה." },
  booking: { what: "קביעת תור", joiner: "אצל", description: "בוחרים זמן פנוי וקובעים בקישור, בלי הרשמה ובלי אפליקציה." },
  manage: { what: "הפגישה שלך", joiner: "אצל", description: "פרטי הפגישה שנקבעה, בקישור אישי." },
  card: { what: "כרטיס ביקור", joiner: "של", description: "כרטיס ביקור דיגיטלי: חיוג, WhatsApp ושמירה באנשי הקשר." },
  // BIZ-01: the business's public page
  page: { what: "דף העסק", joiner: "של", description: "שעות פעילות, קביעת תור, WhatsApp ופנייה לעסק, בלי הרשמה ובלי אפליקציה." },
  // CMP-06: a landing page (the human preview uses the page's own headline as the description)
  landing: { what: "דף", joiner: "של", description: "פרטים והשארת פרטים לעסק, בלי הרשמה ובלי אפליקציה." },
  // BAL-04: always generic (no business name either): the page is never read for a preview
  statement: { what: "דף חשבון", joiner: "מאת", description: "פירוט החובות הפתוחים, בקישור אישי." },
  // DOC-15: always generic as well: the page is never read for a preview (a read counts a view)
  document: { what: "מסמך מהעסק", joiner: "מאת", description: "חשבונית או קבלה שנשלחה אליכם בקישור אישי." },
  // CNS-09 / CNS-10: always generic as well: the page is never read for a preview (a read counts a call)
  preferences: { what: "העדפות דיוור", joiner: "של", description: "בחירה באילו ערוצים לקבל הודעות, בקישור אישי." },
  // LIB-02: always generic as well: the page is never read for a preview (a read counts a view and tells the rep)
  // ADS-06: always generic as well: the page is never read for a preview (a read counts a view)
  ads: { what: "דוח איכות לידים", joiner: "של", description: "תמונה שמורה של מספרי הפרסום, לקריאה בלבד, בקישור אישי." },
  // CHN-02: always generic as well: the page is never read for a preview (a read counts a view)
  agency: { what: "דוח חודשי", joiner: "של", description: "תמונה שמורה של מספרי החודש, לקריאה בלבד, בקישור אישי." },
  // PTL-02: always generic as well: the portal is never read for a preview (a read counts a view)
  portal: { what: "האזור האישי שלך", joiner: "אצל", description: "הצעות מחיר, מסמכים ותשלומים שמחכים לך, בקישור אישי." },
  // PRJ-07: always generic as well: the page is never read for a preview (a read counts a view)
  project: { what: "עדכון פרויקט", joiner: "מאת", description: "מצב הפרויקט שלכם: השלב, ההתקדמות והעדכון האחרון, בקישור אישי." },
  library: { what: "חומר מהעסק", joiner: "מאת", description: "קטלוג, מחירון או מסמך שנשלח אליכם בקישור אישי." },
} as const;

// HEB-07 (backlog 17): the texts of the pages whose customer may prefer English (a quote, an order, a booked meeting's
// personal link), by the language the page functions answer (app.customer_locale_kept). DRAFT wording, like the pages'
// English texts.
export const PREVIEW_TEXTS_EN = {
  quote: { what: "Quote", joiner: "from", description: "View the quote at this link, no sign-up and no app." },
  order: { what: "Order confirmation", joiner: "from", description: "View the order details at this link, no sign-up and no app." },
  manage: { what: "Your meeting", joiner: "with", description: "The details of the meeting you booked, at a personal link." },
} as const;

export type LocalizedPreviewPage = keyof typeof PREVIEW_TEXTS_EN;

/** A page's preview texts in the customer's language (Hebrew for anyone who does not prefer English). */
export function previewTexts(page: LocalizedPreviewPage, locale: PreviewLocale | null | undefined) {
  return locale === "en" ? PREVIEW_TEXTS_EN[page] : PREVIEW_TEXTS[page];
}

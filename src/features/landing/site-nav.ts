import { paths } from "@/lib/paths";

import { INDUSTRY_PAGE_LINKS } from "./industries";

// Issue 31 (1.1): the marketing site's top bar, in one place, so the bar on the computer and the phone's menu list the same
// links. Owner's answer (1088) א: the new labels "ענפים" and "עזרה" are approved; every other label is an existing one.

export type SiteLink = { href: string; label: string };

/** The industries menu's own label (1088 א). */
export const NAV_INDUSTRIES_LABEL = "ענפים";

export const NAV_FEATURES: SiteLink = { href: paths.features, label: "יכולות" };
export const NAV_PRICING: SiteLink = { href: paths.pricing, label: "מחירון" };
/** 1088 א: "עזרה", to the public help center. */
export const NAV_HELP: SiteLink = { href: paths.help, label: "עזרה" };

/** The industry pages under "ענפים", by the pages' own labels ("קליניקות", "סטודיו וקורסים"). */
export const NAV_INDUSTRIES: readonly SiteLink[] = INDUSTRY_PAGE_LINKS.map((page) => ({ href: paths.industry(page.key), label: page.label }));

/** Issue 31 (1.2): `aria-current` of a site link on `pathname`: "page" on the link's own page, "true" on a page below it (a help
 * article under "עזרה"), none for the home page's anchors (/#pricing, /#contact) or elsewhere. */
export function linkCurrent(pathname: string | null | undefined, href: string): "page" | "true" | undefined {
  if (!pathname || href.includes("#")) return undefined;
  const path = href.split("?")[0];
  if (pathname === path) return "page";
  if (path !== "/" && pathname.startsWith(`${path}/`)) return "true";
  return undefined;
}

/** Whether the visitor is on one of the industry pages (the "ענפים" menu is marked then). */
export function onIndustryPage(pathname: string | null | undefined): boolean {
  return NAV_INDUSTRIES.some((item) => linkCurrent(pathname, item.href) !== undefined);
}

// Issue 31 (1.4): the one footer of the whole marketing site, in four columns (owner (1090) א: "מוצר", "ענפים", "חברה",
// "משפטי"), joining every link of the landing footer and the help center's footer. The links' own texts are the existing ones.

export const FOOTER_COLUMN_TITLES = { product: "מוצר", industries: "ענפים", company: "חברה", legal: "משפטי" } as const;

/** "מוצר": the capabilities, the price list, the roadmap, the status page and the developers' page. */
export const FOOTER_PRODUCT: readonly SiteLink[] = [
  NAV_FEATURES,
  NAV_PRICING,
  { href: paths.roadmap, label: "מפת דרכים" },
  { href: paths.status, label: "מצב המערכת" },
  { href: paths.developers, label: "למפתחים" },
];

/** Issue 31 (1.6, owner (1091) א): "יצירת קשר", to the home page's existing contact form (no new form). */
export const FOOTER_CONTACT: SiteLink = { href: paths.contactForm, label: "יצירת קשר" };

/** "חברה": about, the help center and the contact form; the phone and WhatsApp links follow them in the component. */
export const FOOTER_COMPANY: readonly SiteLink[] = [{ href: paths.about, label: "אודות" }, { href: paths.help, label: "מרכז עזרה" }, FOOTER_CONTACT];

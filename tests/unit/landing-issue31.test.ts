import { readdirSync, readFileSync, statSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { NAV_FEATURES, NAV_HELP, NAV_INDUSTRIES, NAV_INDUSTRIES_LABEL, NAV_PRICING } from "@/features/landing/site-nav";
import { paths } from "@/lib/paths";

// Issue 31: the marketing site's order and navigation (owner's answers 1088-1095).
const LANDING = "src/features/landing/components";
const read = (file: string) => readFileSync(file, "utf8");
const navSource = () => {
  const src = read(`${LANDING}/sections.tsx`);
  return src.slice(src.indexOf("export function LandingNav("), src.indexOf("function ProductMock("));
};

describe("issue 31", () => {
  it("1.1: the bar names יכולות, ענפים (קליניקות, סטודיו וקורסים), מחירון and עזרה; the phone's menu holds them all", () => {
    expect(NAV_FEATURES).toEqual({ href: paths.features, label: "יכולות" });
    expect(NAV_PRICING.label).toBe("מחירון");
    expect(NAV_HELP).toEqual({ href: paths.help, label: "עזרה" });
    expect(NAV_INDUSTRIES_LABEL).toBe("ענפים");
    expect(NAV_INDUSTRIES).toEqual([
      { href: "/industries/clinic", label: "קליניקות" },
      { href: "/industries/studio", label: "סטודיו וקורסים" },
    ]);
    const nav = navSource();
    const bar = nav.slice(nav.indexOf('aria-label="ניווט באתר"'), nav.indexOf('aria-label="כניסה והרשמה"'));
    const order = ["NAV_FEATURES", "NAV_INDUSTRIES_LABEL", "NAV_PRICING", "NAV_HELP"].map((name) => bar.indexOf(name));
    expect(order.every((at) => at > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    const menu = nav.slice(nav.indexOf("styles.navMenu"));
    for (const name of ["NAV_FEATURES", "NAV_INDUSTRIES_LABEL", "NAV_INDUSTRIES.map", "NAV_PRICING", "NAV_HELP", "paths.login"]) expect(menu).toContain(name);
    // both menus are <details> closed by Escape, a click outside and a new page
    expect(nav.match(/data-nav-disclosure=""/g)).toHaveLength(2);
    const closer = read(`${LANDING}/nav-disclosures.tsx`);
    expect(closer).toContain('event.key !== "Escape"');
    expect(closer).toContain("usePathname()");
  });
});

describe("issue 31 (1.2)", () => {
  it("marks the current page's link with aria-current, a page below it with true, and never an anchor", async () => {
    const { linkCurrent, onIndustryPage } = await import("@/features/landing/site-nav");
    expect(linkCurrent("/features", "/features")).toBe("page");
    expect(linkCurrent("/help/import", "/help")).toBe("true");
    expect(linkCurrent("/help", "/help")).toBe("page");
    expect(linkCurrent("/", "/#pricing")).toBeUndefined();
    expect(linkCurrent("/features", "/")).toBeUndefined();
    expect(linkCurrent("/helpers", "/help")).toBeUndefined();
    expect(linkCurrent(null, "/help")).toBeUndefined();
    expect(onIndustryPage("/industries/clinic")).toBe(true);
    expect(onIndustryPage("/features")).toBe(false);
    const nav = navSource();
    expect(nav).not.toMatch(/<Link href=\{NAV_/);
    expect(nav).toContain("<CurrentLink href={NAV_FEATURES.href}>{NAV_FEATURES.label}</CurrentLink>");
    expect(read(`${LANDING}/current-link.tsx`)).toContain("aria-current={current}");
    expect(read(`${LANDING}/landing.module.css`)).toMatch(/\.navLinks a\[aria-current\],[^{]*\{[^}]*text-decoration: underline;/);
  });
});

describe("issue 31 (1.3)", () => {
  it("the price list has its own page with the full content; the home page keeps a short version and /#pricing", async () => {
    const { landingPageHref, signupClickHref } = await import("@/features/landing/measure");
    expect(paths.pricing).toBe("/pricing");
    // the home page carries its visit's source on, so /pricing's /go/signup links count the same source (LND-14)
    expect(landingPageHref("/pricing", "direct")).toBe("/pricing");
    expect(landingPageHref("/pricing", "facebook", "0123456789abcdef")).toBe("/pricing?utm_source=facebook&ref=0123456789abcdef");
    expect(landingPageHref("/pricing", "other", "bad")).toBe("/pricing?utm_source=other");
    const page = read("src/app/pricing/page.tsx");
    expect(page).toContain("const source = landingSource(query.utm_source);");
    expect(page).toContain("const partner = signupPartnerCode(query.ref);");
    expect(page).toContain("const signupHref = signupClickHref(pricingPageSource(query.utm_source), partner);");
    expect(page).toContain("<LandingFooter pricingHref={pricingHref} />");
    expect(page).toContain("readPublicPlans()");
    // the description is the section's existing heading, word for word
    expect(page).toContain('description: "מחיר ברור לחודש. בלי הפתעות.",');
    expect(read(`${LANDING}/pricing-section.tsx`)).toContain("מחיר ברור לחודש. בלי הפתעות.");
    expect(page).not.toContain("recordLandingEvent");
    expect(page).toContain('<PricingSection plans={plans} waiting={waiting} signupHref={signupHref} heading="h1" />');
    expect(signupClickHref("facebook")).toBe("/go/signup?src=facebook");
    const home = read("src/app/page.tsx");
    expect(home).toContain("const pricingHref = landingPageHref(paths.pricing, source, partner);");
    expect(home).toContain("fullHref={pricingHref}");
    expect(home).toContain("pricingHref={pricingHref}");
    const section = read(`${LANDING}/pricing-section.tsx`);
    expect(section).toContain('id="pricing"');
    // the short version: no table and no "בכל החבילות" note, a link to the full one instead
    expect(section).toMatch(/\{fullHref \? \([^]*<a href=\{fullHref\}>טבלת השוואה מלאה<\/a>[^]*\) : \([^]*<details className=\{styles\.all\}>[^]*<PricingFootnote/);
    const cards = read(`${LANDING}/price-cards.tsx`);
    expect(cards).toMatch(/\{fullHref \? null : \(\s*<div className=\{styles\.toggle\}/);
    expect(cards).toMatch(/\{fullHref \? null : \(\s*<div id=\{backId\}/);
    expect(cards).toContain("href={`${fullHref}#${titleId}`}");
    // the screen-reader words the sign-up button already uses
    expect(cards).toContain('מה כלול? ←<span className="sr-only"> לחבילה {plan.name}</span>');
    // every sign-up button keeps the counted link with the plan (unchanged)
    expect(cards).toContain("signupHrefWithPlan(signupHref, plan.key)");
    for (const file of ["src/lib/supabase/proxy.ts"]) expect(read(file)).toContain('"/pricing",');
    expect(read("src/app/robots.ts")).toContain('"/pricing$"');
  });
});

describe("issue 31 (1.4)", () => {
  it("one footer for the whole site, in four columns that join both old footers' links", async () => {
    const { FOOTER_COLUMN_TITLES, FOOTER_PRODUCT, FOOTER_COMPANY } = await import("@/features/landing/site-nav");
    const { LEGAL_DOCUMENTS } = await import("@/features/legal/documents");
    expect(FOOTER_COLUMN_TITLES).toEqual({ product: "מוצר", industries: "ענפים", company: "חברה", legal: "משפטי" });
    expect(FOOTER_PRODUCT.map((l) => l.label)).toEqual(["יכולות", "מחירון", "מפת דרכים", "מצב המערכת", "למפתחים"]);
    expect(FOOTER_PRODUCT.map((l) => l.href)).toEqual([paths.features, paths.pricing, paths.roadmap, paths.status, paths.developers]);
    expect(FOOTER_COMPANY.map((l) => l.label)).toEqual(["אודות", "מרכז עזרה", "יצירת קשר"]);
    expect(LEGAL_DOCUMENTS.map((d) => d.title)).toEqual(["תנאי שימוש", "מדיניות פרטיות", "הסכם עיבוד מידע", "קבלני משנה", "ביטול והחזרים", "מדיניות שימוש הוגן", "הצהרת נגישות"]);
    const src = read(`${LANDING}/sections.tsx`);
    const footer = src.slice(src.indexOf("export function LandingFooter("));
    for (const id of ["footer-product", "footer-industries", "footer-company", "footer-legal"]) expect(footer).toContain(`aria-labelledby="${id}"`);
    expect(footer).toContain("NAV_INDUSTRIES.map");
    expect(footer).toContain("<a href={SUPPORT.telHref} dir=\"ltr\">");
    // every legal document, not the four the landing footer used to pick
    expect(footer).toContain("{LEGAL_DOCUMENTS.map((doc) => (");
    expect(footer).not.toContain("LEGAL_DOCUMENTS.filter");
    // the pause control is the legal column's last item, beside the accessibility statement
    expect(footer.indexOf("LEGAL_DOCUMENTS.map")).toBeLessThan(footer.indexOf("<PauseButton />"));
    // the help center, the legal pages and the developers' page show the same footer
    const shell = read("src/components/public-shell.tsx");
    expect(shell).toMatch(/<div className=\{styles\.chrome\}>\s*<LandingFooter \/>/);
    expect(shell).not.toContain("SiteFooter");
    const css = read(`${LANDING}/landing.module.css`);
    expect(css).toMatch(/\.footerCols \{\s*display: grid;\s*grid-template-columns: repeat\(4, minmax\(0, 1fr\)\);/);
    expect(css).toMatch(/@media \(max-width: 760px\) \{\s*\.footerCols \{\s*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/);
  });
});

describe("issue 31 (1.5)", () => {
  it("the help center, legal and developer pages carry the site's own top bar; their reading area stays light", () => {
    const shell = read("src/components/public-shell.tsx");
    expect(shell).toContain("<LandingNav signupHref={signupHref} />");
    expect(shell).not.toMatch(/כניסה למערכת|Wordmark|<SkipLink/);
    expect(shell).toContain('<main id={MAIN_CONTENT_ID} className="mx-auto w-full max-w-5xl flex-1');
    expect(read("src/components/public-shell.tsx")).toContain('className="flex min-h-dvh flex-col bg-surface"');
    for (const layout of ["src/app/legal/layout.tsx", "src/app/developers/page.tsx"]) expect(read(layout)).toContain("<PublicShell>");
    // the help center passes its counting link (src=help, owner 30 December 2026)
    expect(read("src/app/help/layout.tsx")).toContain("<PublicShell signupHref={innerPageSignupHref(paths.help)}>");
  });
});

describe("issue 31 (1.6)", () => {
  it("'יצירת קשר' in the footer's company column leads to the home page's existing form", async () => {
    const { FOOTER_CONTACT, FOOTER_COMPANY } = await import("@/features/landing/site-nav");
    expect(FOOTER_CONTACT).toEqual({ href: "/#contact", label: "יצירת קשר" });
    expect(FOOTER_COMPANY).toContain(FOOTER_CONTACT);
    expect(read(`${LANDING}/contact-section.tsx`)).toContain('id="contact"');
  });
});

describe("issue 31 (2.2)", () => {
  it("one closing section: the self sign-up beside the existing form, #contact on the form, stacked on a phone", () => {
    const closing = read(`${LANDING}/contact-section.tsx`);
    expect(closing).toMatch(/<section aria-labelledby="cta-title contact-title"[^>]*>\s*<div className=\{`\$\{styles\.wrap\} \$\{styles\.closingGrid\}`\}>\s*<Cta signupHref=\{signupHref\} \/>\s*<ContactSection /);
    expect(closing).toContain('<div id="contact" className={`${styles.closingPart} ${styles.closingForm}`}>');
    const cta = read(`${LANDING}/sections.tsx`);
    expect(cta).toMatch(/<div className=\{`\$\{styles\.cta\} \$\{styles\.closingPart\}`\}>\s*<h2 id="cta-title"/);
    const page = read("src/app/page.tsx");
    expect(page).not.toMatch(/<Cta |<ContactSection /);
    expect(page.indexOf("<Faq ")).toBeLessThan(page.indexOf("<Closing "));
    const css = read(`${LANDING}/landing.module.css`);
    expect(css).toMatch(/@media \(max-width: 820px\) \{\s*\.closingGrid \{\s*grid-template-columns: 1fr;/);
  });
});

describe("issue 31 (2.3)", () => {
  it("no page shows the pause control in its hero: it is only the footer's, on the pages that move", () => {
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(`${dir}/${f}`).isDirectory() ? walk(`${dir}/${f}`) : [`${dir}/${f}`]));
    const users = [...walk("src/app"), ...walk("src/features")].filter((f) => /\.tsx$/.test(f) && read(f).includes("<PauseButton"));
    expect(users).toEqual([`${LANDING}/sections.tsx`]);
    expect(read("src/app/page.tsx")).toContain("<LandingFooter pauseControl pricingHref={pricingHref} />");
    expect(read(`${LANDING}/industry-page.tsx`)).toContain("<LandingFooter pauseControl />");
  });
});

describe("issue 31 (3.1)", () => {
  it("the capabilities page shows six groups, the brief's names and assignment, every card exactly once", async () => {
    const { FEATURE_GROUPS, featureHelpHref, groupedFeatures } = await import("@/features/landing/feature-groups");
    const { FEATURES, shownFeatures } = await import("@/features/landing/catalog");
    const title = (key: string) => FEATURES.find((f) => f.key === key)?.title;
    expect(FEATURE_GROUPS.map((g) => [g.title, g.keys.map(title)])).toEqual([
      ["לידים וקליטה", ["לידים", "טפסים לקליטת לידים", "כרטיס ביקור וקוד QR", "ייבוא מאקסל", "חבר מביא חבר"]],
      ["מכירה", ["אנשי קשר וחברות", "עסקאות ותהליך מכירה", "הצעות מחיר", "הזמנות", "מסמכים לחתימה", "יעדים"]],
      ["כסף", ["תשלומים וגבייה", "כמה כסף מחכה לכם", "כרטיסיות"]],
      ["תורים ושירות", ["דף קביעת תור", "רשימת המתנה לתורים", "יומן ופגישות", "שיעורים קבוצתיים", "פניות שירות", "אזור אישי ללקוח", "סקר המלצה (NPS)"]],
      ["עבודה יומיומית וצוות", ["משימות ותזכורות", "אוטומציות", "דוחות", "בונה דוחות ודשבורדים", "פרויקטים ורישום שעות", "קבצים", "חיפוש", "אפליקציה לטלפון עם התראות", "צוותים והרשאות"]],
      ["אבטחה וחיבורים", ["אבטחה ואימות דו-שלבי", "API למפתחים"]],
    ]);
    const grouped = FEATURE_GROUPS.flatMap((g) => g.keys);
    expect([...grouped].sort()).toEqual(FEATURES.map((f) => f.key).sort());
    // a capability the page leaves out (NPS without a sending provider) is left out of its group too
    expect(groupedFeatures(shownFeatures(false)).flatMap((g) => g.features.map((f) => f.key))).not.toContain("nps_surveys");
    // only a published guide is linked: drafts never are
    expect(featureHelpHref("leads")).toBe("/help/leads");
    expect(featureHelpHref("mobile")).toBe("/help/install-app");
    expect(featureHelpHref("booking")).toBeNull();
    for (const key of ["quotes", "orders", "payments", "calendar", "tickets", "projects"]) expect(featureHelpHref(key), key).toBeNull();
    const page = read("src/app/features/page.tsx");
    expect(page).toContain("groupedFeatures(features)");
    expect(page).toContain('<a href={`#${group.id}`}>{group.title}</a>');
  });
});

describe("issue 31 (3.2)", () => {
  it("the industry pages show four lists of the kit, the rest behind 'הצגת הכול', and offer a call back beside sign-up", async () => {
    const { SETUP_SHOWN } = await import("@/features/landing/components/industry-page");
    const { industryPage, INDUSTRY_PAGE_KEYS } = await import("@/features/landing/industries");
    expect(SETUP_SHOWN).toBe(4);
    for (const key of INDUSTRY_PAGE_KEYS) expect(industryPage(key).setup.length, key).toBeGreaterThan(SETUP_SHOWN);
    const page = read(`${LANDING}/industry-page.tsx`);
    expect(page).toContain("setup.slice(0, SETUP_SHOWN).map(setupGroup)");
    expect(page).toMatch(/<details className=\{styles\.setupAll\}>\s*<summary>הצגת הכול<\/summary>\s*<ul className=\{styles\.indSetup\}>\{setup\.slice\(SETUP_SHOWN\)\.map\(setupGroup\)\}<\/ul>/);
    // the home page's own button text, to the home page's existing form
    expect(read(`${LANDING}/sections.tsx`)).toMatch(/<a href="#contact" className=\{`\$\{styles\.btn\} \$\{styles\.ghost\}`\}>\s*שנחזור אליכם/);
    expect(page).toMatch(/<Link href=\{paths\.contactForm\} className=\{`\$\{styles\.btn\} \$\{styles\.ctaGhost\}`\}>\s*שנחזור אליכם\s*<\/Link>/);
  });
});

describe("issue 31 (3.3)", () => {
  it("the about page shows the founder's quote and the ways to reach us, and nothing new about the business", () => {
    const page = read("src/app/about/page.tsx");
    expect(page).toContain("<Quote />");
    expect(page).toContain("{FOOTER_CONTACT.label}");
    expect(page).toContain("<a href={SUPPORT.telHref} dir=\"ltr\">");
    expect(page).toMatch(/<a href=\{SUPPORT\.whatsappHref\} dir="ltr" target="_blank" rel="noopener noreferrer">\s*WhatsApp \{SUPPORT_PHONE\}\s*<span className="sr-only">\(נפתח בחלון חדש\)<\/span>/);
    // (1095) ב: no photo
    expect(page).not.toMatch(/<Image|<img/);
  });
});

describe("issue 31 (review)", () => {
  it("the bar moves its links into the menu up to 820px (600 and 768 included), so they never overflow", () => {
    const css = read(`${LANDING}/landing.module.css`);
    const at = css.indexOf("/* issue 29 (2.1)");
    const block = css.slice(at, css.indexOf("\n}\n", at));
    const width = Number(/@media \(max-width: (\d+)px\)/.exec(block)?.[1]);
    for (const viewport of [375, 600, 768, 820]) expect(viewport <= width, String(viewport)).toBe(true);
    expect(1024 <= width).toBe(false);
    expect(block).toMatch(/\.navLinks,\s*\.navLogin \{\s*display: none;/);
    expect(block).toMatch(/\.navMenu \{\s*display: block;/);
  });
});

describe("issue 31 (review 2)", () => {
  it("the footer's price list link carries the home page's source too", () => {
    const src = read(`${LANDING}/sections.tsx`);
    const footer = src.slice(src.indexOf("export function LandingFooter("));
    expect(footer).toContain("<CurrentLink href={link === NAV_PRICING ? pricingHref : link.href}>{link.label}</CurrentLink>");
    expect(read("src/app/page.tsx")).toContain("<LandingFooter pauseControl pricingHref={pricingHref} />");
  });
});

describe("issue 31 (review 4)", () => {
  it(".chrome defines the radius and shadow the bar's menus use, as .page does", () => {
    const css = read(`${LANDING}/landing.module.css`);
    const rule = (sel: string) => css.slice(css.indexOf(`${sel} {`), css.indexOf("}", css.indexOf(`${sel} {`)));
    for (const name of ["--ln-r:", "--ln-shadow:"]) {
      expect(rule(".page"), name).toContain(name);
      expect(rule(".chrome"), name).toContain(name);
    }
  });
});

describe("issue 31 (review 7)", () => {
  it("the computer's industries menu closes when the focus moves out of it", () => {
    expect(navSource()).toContain('<details className={styles.navDrop} data-nav-disclosure="" data-nav-close-on-blur="">');
    const closer = read(`${LANDING}/nav-disclosures.tsx`);
    expect(closer).toContain('document.addEventListener("focusout", onFocusOut);');
    expect(closer).toContain("if (!(to instanceof Node)) return;");
  });
});

describe("issue 31 (review 8)", () => {
  it("the phone's bottom bar hides while any part of the closing section is on screen", () => {
    expect(read(`${LANDING}/sticky-bar.tsx`)).toContain('const contact = document.getElementById("contact")?.closest("section") ?? null;');
    expect(read(`${LANDING}/contact-section.tsx`)).toMatch(/<section aria-labelledby="cta-title contact-title"/);
  });
});

describe("issue 31 (review 11)", () => {
  it("the footer's WhatsApp link opens a new tab and says so, as the help center's footer did; the nav keeps its label", () => {
    const src = read(`${LANDING}/sections.tsx`);
    const footer = src.slice(src.indexOf("export function LandingFooter("));
    expect(footer).toMatch(/<a href=\{SUPPORT\.whatsappHref\} dir="ltr" target="_blank" rel="noopener noreferrer">\s*WhatsApp \{SUPPORT_PHONE\}\s*<span className="sr-only">\(נפתח בחלון חדש\)<\/span>/);
    expect(footer).toContain('<nav aria-label="מידע ומסמכים" className={styles.footerCols}>');
  });
});

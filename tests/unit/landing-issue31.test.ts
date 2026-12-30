import { readFileSync } from "node:fs";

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
    expect(paths.pricingSection).toBe("/#pricing");
    // the home page carries its visit's source on, so /pricing's /go/signup links count the same source (LND-14)
    expect(landingPageHref("/pricing", "direct")).toBe("/pricing");
    expect(landingPageHref("/pricing", "facebook", "0123456789abcdef")).toBe("/pricing?utm_source=facebook&ref=0123456789abcdef");
    expect(landingPageHref("/pricing", "other", "bad")).toBe("/pricing?utm_source=other");
    const page = read("src/app/pricing/page.tsx");
    expect(page).toContain("signupClickHref(landingSource(query.utm_source), signupPartnerCode(query.ref))");
    expect(page).toContain("readPublicPlans()");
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
    // every sign-up button keeps the counted link with the plan (unchanged)
    expect(cards).toContain("signupHrefWithPlan(signupHref, plan.key)");
    for (const file of ["src/lib/supabase/proxy.ts"]) expect(read(file)).toContain('"/pricing",');
    expect(read("src/app/robots.ts")).toContain('"/pricing$"');
  });
});

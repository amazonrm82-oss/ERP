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

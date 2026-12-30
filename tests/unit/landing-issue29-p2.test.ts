import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { stickyBarShown } from "@/features/landing/components/sticky-bar";
import { pricingFootnote, pricingFootnoteParts, SOON_LINE } from "@/features/landing/pricing";

// Issue 29 (the owner's homepage review), priorities 2 and 3: layout only, no new text.
const read = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");
const LANDING = "src/features/landing/components";
const css = () => read(`${LANDING}/landing.module.css`);
const rule = (sheet: string, selector: string) => {
  const at = sheet.indexOf(`${selector} {`);
  return at < 0 ? "" : sheet.slice(at, sheet.indexOf("}", at) + 1);
};

describe("issue 29, priorities 2 and 3", () => {
  it("3.1: the pause control sits in the home page's footer beside the legal links, not in the hero, and still stops everything", () => {
    const sections = read(`${LANDING}/sections.tsx`);
    const hero = sections.slice(sections.indexOf("export function Hero("), sections.indexOf("export const MARQUEE_KINDS"));
    expect(hero).not.toContain("<PauseButton");
    const footer = sections.slice(sections.indexOf("export function LandingFooter("));
    expect(footer).toMatch(/pauseControl \? \(\s*<li className=\{styles\.pauseItem\}>\s*<PauseButton \/>/);
    expect(read("src/app/page.tsx")).toContain("<LandingFooter pauseControl pricingHref={pricingHref} />");
    expect(rule(css(), ".pause")).toContain("min-height: 44px");
    expect(rule(css(), ".pauseItem:empty")).toContain("display: none");
    const pause = read(`${LANDING}/pause-button.tsx`);
    expect(pause).toContain("LANDING_MOTION_EVENT");
    expect(pause).toContain("pauseAnimations");
  });

  it("3.3: the small links are 44px targets without changing the text's size", () => {
    const sheet = css();
    expect(rule(sheet, ".more a")).toContain("min-height: 44px");
    expect(sheet).toMatch(/\.footer a,\n\.footer li a \{[^}]*min-height: 44px/);
    expect(rule(sheet, ".tiny a")).toMatch(/padding-block: 13px;\s*margin-block: -13px;/);
  });

  it("3.4: the honeypots stay out of screen readers and the keyboard", () => {
    for (const file of ["contact-form.tsx", "price-cards.tsx"]) {
      const src = read(`${LANDING}/${file}`);
      expect(src, file).toMatch(/<div className=\{styles\.hp\} aria-hidden="true">\s*<label>\s*אל תמלאו <input name=\{\w+\} tabIndex=\{-1\} autoComplete="off" \/>/);
    }
  });

  it("2.8: H3 at 700 and less space around the founder's quote and the questions", () => {
    const sheet = css();
    expect(sheet).toMatch(/\.page h3 \{\s*font-weight: 700;/);
    expect(sheet.indexOf(".secTight {")).toBeGreaterThan(sheet.indexOf(".sec {"));
    const sections = read(`${LANDING}/sections.tsx`);
    expect(sections).toContain('aria-label="מהמייסד" className={`${styles.sec} ${styles.secTight} ${styles.alt}`}');
    expect(sections).toContain('aria-labelledby="faq-title" className={`${styles.sec} ${styles.secTight}`}');
  });

  it("2.5: the footnote shows as a short line and a list, with the same words as the one-line footnote", () => {
    const parts = pricingFootnoteParts(true);
    expect(parts.soonLine).toBe(SOON_LINE);
    expect(pricingFootnote(true)).toBe(`${SOON_LINE} בכל החבילות: ${parts.core.join(", ")}. ${parts.privacyLine}`);
    expect(pricingFootnoteParts(false).soonLine).toBeNull();
    expect(pricingFootnote(false)).toBe(`בכל החבילות: ${parts.core.join(", ")}. ${parts.privacyLine}`);
    expect(read(`${LANDING}/pricing-section.tsx`)).toContain("<PricingFootnote showsSoon={pricingShowsSoon(cards, rows)} />");
  });

  it("2.2: on a phone the recommended plan is shown first (CSS order, the markup keeps the plans' order)", () => {
    const sheet = css();
    const phone = sheet.slice(sheet.indexOf("@media (max-width: 560px) {\n  .plans {"));
    expect(phone.slice(1)).toMatch(/^[^@]*\.plans > \.rec \{\s*order: -1;/);
    expect(read(`${LANDING}/price-cards.tsx`)).toContain("plan.highlighted ? styles.rec");
  });

  it("2.4: on a phone no text in the hero's product picture is under 12px", () => {
    const sheet = css();
    const at = sheet.indexOf("/* issue 29 (2.4)");
    expect(sheet.lastIndexOf("@media (max-width: 700px) {", at)).toBeGreaterThan(sheet.indexOf("/* product mock */"));
    expect(sheet.slice(at, sheet.indexOf("}", at))).toMatch(/\.st,\s*\.toastT \{\s*font-size: 0\.75rem;/);
  });

  it("2.6: the contact form's Turnstile is dark on the always-dark landing page; other forms keep the page's theme", () => {
    expect(read(`${LANDING}/contact-form.tsx`)).toContain('action={TURNSTILE_ACTIONS.contact} theme="dark"');
    expect(read("src/features/auth/components/turnstile-widget.tsx")).toContain('theme: theme ?? turnstileTheme(document.documentElement.getAttribute("data-theme"))');
  });

  it("2.1: on a phone the bar is one row of 56px at most: logo, הרשמה and a menu holding יכולות, מחירון and כניסה", () => {
    const sections = read(`${LANDING}/sections.tsx`);
    const nav = sections.slice(sections.indexOf("export function LandingNav("), sections.indexOf("function ProductMock("));
    const menu = nav.slice(nav.indexOf('<details className={styles.navMenu} data-nav-disclosure="">'));
    expect(menu).toContain(">תפריט</summary>");
    // issue 31 (1.1): the menu holds the bar's links from site-nav.ts, and sign-in
    for (const link of ["NAV_FEATURES", "NAV_HELP"]) expect(menu).toContain(`<CurrentLink href={${link}.href}>{${link}.label}</CurrentLink>`);
    // issue 31 (1.3): the price list's link carries the home page's source (pricingHref)
    expect(menu).toContain("<CurrentLink href={pricingHref}>{NAV_PRICING.label}</CurrentLink>");
    expect(menu).toContain("<Link href={paths.login}>כניסה</Link>");
    const sheet = css();
    const phone = sheet.slice(sheet.indexOf("/* issue 29 (2.1)"));
    expect(phone).toMatch(/\.navInner \{\s*min-height: 56px;/);
    expect(phone).toMatch(/\.navLinks,\s*\.navLogin \{\s*display: none;/);
    expect(phone).toMatch(/\.navMenu \{\s*display: block;/);
    expect(rule(sheet, ".navMenu")).toContain("display: none");
    expect(rule(sheet, ".navMenu a")).toContain("min-height: 44px");
  });

  it("2.3: the phone's bottom bar carries the page's own sign-up link and the footer's WhatsApp link, hidden near the hero and the form", () => {
    expect(stickyBarShown(true, false)).toBe(false);
    expect(stickyBarShown(false, true)).toBe(false);
    expect(stickyBarShown(true, true)).toBe(false);
    expect(stickyBarShown(false, false)).toBe(true);
    const bar = read(`${LANDING}/sticky-bar.tsx`);
    expect(bar).toContain("hidden={!shown}");
    expect(bar).toMatch(/>\s*הרשמה\s*</);
    const page = read("src/app/page.tsx");
    expect(page).toContain("<StickyBar signupHref={signupHref} whatsappHref={SUPPORT.whatsappHref} whatsappLabel={`WhatsApp ${SUPPORT_PHONE}`} />");
    // the same label as the footer's WhatsApp link
    expect(read(`${LANDING}/sections.tsx`)).toMatch(/<a href=\{SUPPORT\.whatsappHref\} dir="ltr" target="_blank" rel="noopener noreferrer">\s*WhatsApp \{SUPPORT_PHONE\}/);
    const sheet = css();
    expect(rule(sheet, ".sticky")).toContain("display: none");
    expect(sheet).toMatch(/\.sticky:not\(\[hidden\]\) \{[^}]*position: fixed;[^}]*env\(safe-area-inset-bottom/);
  });
});

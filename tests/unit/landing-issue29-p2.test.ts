import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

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
    expect(read("src/app/page.tsx")).toContain("<LandingFooter pauseControl />");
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
});

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { LANDING_SCREENSHOTS, Screenshots, SCREENSHOTS_CAPTION, SCREENSHOTS_TITLE } from "@/features/landing/components/screenshots";

// Owner (1068) ב: "ככה זה נראה" with real screenshots, right under the hero and before "שלושה דברים".
const read = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");

describe("landing screenshots (owner 1068)", () => {
  it("uses the owner's heading and caption", () => {
    expect(SCREENSHOTS_TITLE).toBe("ככה זה נראה");
    expect(SCREENSHOTS_CAPTION).toBe("צילום מסך מהמערכת, עם נתוני דוגמה");
    const html = renderToStaticMarkup(createElement(Screenshots));
    expect(html).toContain(">ככה זה נראה</h2>");
    expect(html).toContain("צילום מסך מהמערכת, עם נתוני דוגמה");
  });

  it("sits right after the hero (and its strip) and before 'שלושה דברים'", () => {
    const page = read("src/app/page.tsx");
    const hero = page.indexOf("<Hero ");
    const marquee = page.indexOf("<Marquee />");
    const shots = page.indexOf("<Screenshots />");
    const blocks = page.indexOf("<ProductBlocks ");
    expect(hero).toBeGreaterThan(0);
    expect(marquee).toBeGreaterThan(hero);
    expect(shots).toBeGreaterThan(marquee);
    expect(blocks).toBeGreaterThan(shots);
    // nothing else between the hero's strip and the new section, or between it and the blocks
    expect(page.slice(marquee, blocks).match(/<[A-Z]\w*/g)).toEqual(["<Marquee", "<Screenshots"]);
    expect(read("src/features/landing/components/sections.tsx")).toContain("שלושה דברים שהמערכת עושה בשבילכם כל יום");
  });

  it("every picture has a Hebrew alt, lazy loading, async decoding and its size, and the file exists", () => {
    const html = renderToStaticMarkup(createElement(Screenshots));
    const imgs = html.match(/<img [^>]*>/g) ?? [];
    expect(imgs).toHaveLength(LANDING_SCREENSHOTS.length * 2);
    for (const img of imgs) {
      expect(img).toMatch(/ alt="[^"]*[\u0590-\u05ff][^"]*"/);
      expect(img).toContain('loading="lazy"');
      expect(img).toContain('decoding="async"');
      expect(img).toMatch(/ width="\d+"/);
      expect(img).toMatch(/ height="\d+"/);
    }
    for (const pair of LANDING_SCREENSHOTS) {
      for (const shot of [pair.computer, pair.phone]) {
        expect(shot.alt.trim().length).toBeGreaterThan(10);
        expect(existsSync(path.join(process.cwd(), "public", shot.src))).toBe(true);
      }
      // never upscaled: the computer shot at most 1280px wide, the phone shot at most 360px
      expect(pair.computer.width).toBeLessThanOrEqual(1280);
      expect(pair.phone.width).toBeLessThanOrEqual(360);
    }
  });

  it("on a phone only the phone shots show, one below the other", () => {
    const css = read("src/features/landing/components/landing.module.css");
    const phone = css.slice(css.lastIndexOf("@media (max-width: 820px)"));
    expect(phone).toMatch(/\.shotComputer\s*\{\s*display:\s*none;/);
    expect(phone).toMatch(/\.shotPair\s*\{\s*grid-template-columns:\s*minmax\(0, 1fr\);/);
  });
});

import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { adSourcesSoon } from "@/features/landing/ad-sources";
import { rotGrowsFirst } from "@/features/landing/components/rot-word";
import { HERO_STILL_LEAD } from "@/features/landing/components/sections";
import { annualSavingLabel, annualSavingPercent, planIsFree, planSignupLabel, TRIAL_DAYS } from "@/features/landing/pricing";

// Issue 29 (the owner's homepage review) and the owner's answers of 29 December 2026.
const read = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");
const LANDING = "src/features/landing/components";
const card = (monthly: number, annual: number, soon = false) => ({ soon, monthlyAgorot: monthly, annualAgorot: annual });

describe("issue 29, priority 1", () => {
  it("1.1 / (1066) ב: no draft mark on the public page, the wording versions stay internal", () => {
    for (const file of ["contact-form.tsx", "price-cards.tsx", "sections.tsx", "flow.tsx", "pricing-section.tsx", "contact-section.tsx"]) {
      const src = read(`${LANDING}/${file}`).replace(/\/\/.*$|\/\*[\s\S]*?\*\/|\{\/\*[\s\S]*?\*\/\}/gm, "");
      expect(src, file).not.toContain("נוסח טיוטה");
    }
    expect(read("src/features/landing/contact.ts")).toContain("contact-draft-1");
    expect(read("src/features/landing/waitlist.ts")).toContain("waitlist-draft-1");
  });

  it("1.2: one word painted at a time in one grid cell, no fade-out copy, paused and reduced motion drop the fade", () => {
    const css = read(`${LANDING}/landing.module.css`);
    const rot = css.slice(css.indexOf(".rot {"), css.indexOf(".ctas {"));
    expect(rot).toContain('grid-template-areas: "w"');
    expect(rot).toMatch(/\.rot span\[data-on="false"\] \{\s*visibility: hidden;/);
    expect(rot).not.toMatch(/position:\s*absolute|min-width/);
    expect(rot).toMatch(/from \{\s*opacity: 0\.35/);
    expect(rot).toMatch(/\.page\[data-paused="true"\] \.rot span\[data-on="true"\] \{\s*animation: none;/);
  });

  it("1.2: a longer word waits for the cell to widen, a shorter one is shown at once", () => {
    expect(rotGrowsFirst(0, 1, [40, 60, 60, 30])).toBe(true);
    expect(rotGrowsFirst(2, 3, [40, 60, 60, 30])).toBe(false);
    expect(rotGrowsFirst(1, 2, [40, 60, 60, 30])).toBe(false);
    expect(rotGrowsFirst(0, 1, null)).toBe(false);
  });

  it("(1067) א: under reduced motion the fixed sentence replaces the swapping one, by CSS", () => {
    expect(HERO_STILL_LEAD).toBe("כל הלידים, הלקוחות, העסקאות והכסף של העסק במקום אחד. בעברית, בטלפון ובמחשב.");
    const css = read(`${LANDING}/landing.module.css`);
    const at = css.indexOf("@media (prefers-reduced-motion: reduce)");
    const block = css.slice(at, css.indexOf("\n}\n", at));
    expect(block).toMatch(/\.leadMoving \{\s*display: none;/);
    expect(block).toMatch(/\.leadStill \{\s*display: inline;/);
    expect(css).toMatch(/\.leadStill \{\s*display: none;/);
    const hero = read(`${LANDING}/sections.tsx`);
    expect(hero).toContain("<span className={styles.leadStill}>{HERO_STILL_LEAD}</span>");
  });

  it("1.4: the sources that work today come first, the lead-ad platforms last, with a link to the contact form while soon", () => {
    const flow = read(`${LANDING}/flow.tsx`);
    const order = ["טופס באתר", "קוד QR", "כרטיס ביקור דיגיטלי", "דף קביעת תור", "פייסבוק, Google, TikTok"].map((t) => flow.indexOf(`title: "${t}"`));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(flow).toContain('<a href="#contact" className={styles.adsSoonLink}>');
    expect(adSourcesSoon({ meta: false, google: true, tiktok: false })).toEqual(["פייסבוק ואינסטגרם", "TikTok"]);
    expect(adSourcesSoon({ meta: true, google: true, tiktok: true })).toEqual([]);
  });

  it("(1069) א: the price list's heading", () => {
    expect(read(`${LANDING}/pricing-section.tsx`)).toContain("מחיר ברור לחודש. בלי הפתעות.");
    expect(read(`${LANDING}/pricing-section.tsx`)).not.toContain("מחיר אחד");
  });

  it("1.6: every paid plan starts a trial, a zero-price plan signs up without one", () => {
    expect(planSignupLabel(card(9900, 8300))).toBe("התחילו ניסיון חינם");
    expect(planSignupLabel(card(0, 0))).toBe("הרשמה");
    expect(planIsFree(card(0, 100))).toBe(false);
    // the rule mirrors create_organization: both prices 0 = active, else 'trialing'
    const migration = read("supabase/migrations/20261006021909_partner_referral_once.sql");
    expect(migration).toMatch(/coalesce\(p\.price_monthly_agorot, 0\) = 0\s*and coalesce\(p\.price_annual_agorot, 0\) = 0/);
    expect(read(`${LANDING}/price-cards.tsx`)).toContain("{planSignupLabel(plan)}");
  });

  it("(1071) א: the annual saving is computed from the plans' own prices, rounded down", () => {
    expect(annualSavingPercent([card(10000, 8300), card(20000, 16600)])).toEqual({ top: 17, same: true });
    expect(annualSavingPercent([card(10000, 8300), card(20000, 18000)])).toEqual({ top: 17, same: false });
    expect(annualSavingPercent([card(10000, 8399)])).toEqual({ top: 16, same: true });
    expect(annualSavingPercent([card(10000, 10000), card(0, 0)])).toBeNull();
    expect(annualSavingPercent([card(10000, 9950)])).toBeNull();
    expect(annualSavingPercent([card(10000, 5000, true), card(10000, 9000)])).toEqual({ top: 10, same: true });
    expect(annualSavingPercent([card(10000, 9000), card(10000, 10000)])).toEqual({ top: 10, same: false });
  });

  it("(1070) א / (1083) ב: the kits line carries only the owner's wording", () => {
    expect(read(`${LANDING}/industry-page.tsx`)).not.toContain("ערכה היא קיצור דרך");
  });

  it("(1073) א: the landing's primary blue is #2a5be0 (landing tokens only; white on it is checked in design-tokens.test.ts)", () => {
    const css = read("src/app/globals.css");
    expect(css).toContain("--mx-ln-accent: #2a5be0;");
    expect(read("tests/unit/design-tokens.test.ts")).toContain('["ln-on-accent", "ln-accent"]');
  });

  it("owner answers 1082-1085: trial days in the badge, the kits line, the saving label, the phone menu", () => {
    expect(TRIAL_DAYS).toBe(14);
    expect(read("supabase/migrations/20261006021909_partner_referral_once.sql")).toMatch(/14 days|interval '14 days'|14/);
    const hero = read("src/features/landing/components/sections.tsx");
    expect(hero).toContain("{TRIAL_DAYS} ימי ניסיון חינם · בלי כרטיס אשראי");
    expect(hero).toContain(">תפריט</summary>");
    expect(read("src/features/landing/components/industry-page.tsx")).toContain(
      "המערכת מתאימה לכל הענפים שבפס. לחלקם הכנו ערכת התחלה מוכנה — וגם בלעדיה מתחילים באותה קלות.",
    );
    expect(annualSavingLabel({ top: 17, same: true })).toBe("חיסכון של 17%");
    expect(annualSavingLabel({ top: 17, same: false })).toBe("חיסכון של עד 17%");
    expect(annualSavingLabel(null)).toBeNull();
    expect(read("src/features/landing/components/price-cards.tsx")).toContain("annualSavingLabel(annualSavingPercent(cards))");
  });
});

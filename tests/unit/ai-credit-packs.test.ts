import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { aiPackBlockedText, AI_PACK_SIZE_RANGE, parseAiPackCredits, parseAiPackPrice, parseAiPackQuote, parseAiPacks, parsePlatformAiPacks, showAiPacks } from "@/features/ai-packs/packs";
import { REQUEST_PURPOSES } from "@/features/platform/billing-screen";
import { PURPOSE_LABELS } from "@/features/subscription-billing/summary";

// BIL-13 (owner (822) א): AI credit packs: mirrors and parsers
const migration = () => {
  const dir = join(process.cwd(), "supabase/migrations");
  const file = readdirSync(dir).find((f) => f.endsWith("_ai_credit_packs.sql"));
  expect(file).toBeDefined();
  return readFileSync(join(dir, file as string), "utf8");
};

describe("BIL-13: the packs' mirrors", () => {
  it("the size range is the migration's; no price is seeded", () => {
    const sql = migration();
    expect(sql).toMatch(new RegExp(`credits\\s+integer primary key check \\(credits between ${AI_PACK_SIZE_RANGE.min} and ${AI_PACK_SIZE_RANGE.max}\\)`));
    expect(sql).not.toMatch(/insert into app\.ai_pack_prices\s*\(credits, price_agorot\)/i);
  });
  it("the purpose is labelled and filterable", () => {
    expect(PURPOSE_LABELS.ai_pack).toBeTruthy();
    expect((REQUEST_PURPOSES as readonly string[]).includes("ai_pack")).toBe(true);
  });
});

describe("BIL-13: parsers", () => {
  it("reads the packs; hidden while nothing is on sale and nothing is held", () => {
    const p = parseAiPacks({
      allowed: true,
      packs: [{ credits: 200, price_agorot: 2900 }, { credits: "x", price_agorot: 1 }],
      balance: 0,
      plan_quota: 100,
      used: 3,
      movements: [{ kind: "purchase", amount: 200, balance_after: 200, at: "2026-12-24T00:00:00Z" }, { kind: "charge", amount: -1, balance_after: 1, at: "x" }],
    });
    expect(p?.packs).toEqual([{ credits: 200, priceAgorot: 2900 }]);
    expect(p?.movements).toHaveLength(1);
    expect(p && showAiPacks(p)).toBe(true);
    expect(showAiPacks({ packs: [], balance: 0, planQuota: 1, used: 0, movements: [] })).toBe(false);
    expect(showAiPacks({ packs: [], balance: 5, planQuota: 1, used: 0, movements: [] })).toBe(true);
    expect(parseAiPacks({ allowed: false })).toBeNull();
  });
  it("reads a quote and refuses a malformed one", () => {
    expect(parseAiPackQuote(200, { allowed: true, credits: 200, net_agorot: 2900, vat_rate_bp: 1800, vat_agorot: 522, total_agorot: 3422 })).toMatchObject({ ok: true, totalAgorot: 3422 });
    expect(parseAiPackQuote(200, { allowed: true, credits: 200, net_agorot: 2900, vat_rate_bp: 1800, vat_agorot: 522, total_agorot: 1 })).toBeNull();
    expect(parseAiPackQuote(200, { allowed: true, refused: "billing:ai_pack" })).toEqual({ credits: 200, ok: false, refused: "billing:ai_pack" });
  });
  it("says why buying is closed", () => {
    const base = { providerReady: true, owner: true, hasMethod: true };
    const ok = { credits: 200, ok: true as const, netAgorot: 1, vatAgorot: 0, vatRateBp: 0, totalAgorot: 1 };
    expect(aiPackBlockedText({ ...base, providerReady: false, offers: [] })).toContain("דברו איתנו");
    expect(aiPackBlockedText({ ...base, owner: false, offers: [] })).toContain("הבעלים");
    expect(aiPackBlockedText({ ...base, offers: [{ credits: 200, ok: false, refused: "billing:cancel_scheduled" }] })).toContain("ביטול");
    expect(aiPackBlockedText({ ...base, hasMethod: false, offers: [ok] })).toContain("אמצעי תשלום");
    expect(aiPackBlockedText({ ...base, offers: [ok] })).toBeNull();
  });
  it("reads the platform's list and typed sizes and prices", () => {
    expect(parsePlatformAiPacks({ packs: [{ credits: 200, price_agorot: null, updated_at: "x" }, { credits: "y" }] })).toEqual([{ credits: 200, priceAgorot: null, updatedAt: "x" }]);
    expect(parseAiPackCredits("1,000")).toBe(1000);
    expect(parseAiPackCredits("5")).toBeNull();
    expect(parseAiPackPrice("")).toBeNull();
    expect(parseAiPackPrice("₪ 29")).toBe(2900);
    expect(parseAiPackPrice("0")).toBeUndefined();
    expect(parseAiPackPrice("1.5")).toBeUndefined();
  });
});

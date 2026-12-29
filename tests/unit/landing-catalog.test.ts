import { describe, expect, it } from "vitest";

import { FEATURES, LIVE_FEATURES, shownFeatures } from "@/features/landing/catalog";
import { PLAN_VALUES, SOLD_PLANS } from "@/lib/plan-keys";

describe("landing page catalog (LND-03, LND-04)", () => {
  it("lists every part of the system the spec names, each once", () => {
    const keys = FEATURES.map((feature) => feature.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of ["leads", "contacts", "deals", "tasks", "forms", "automations", "reports", "import", "files", "search", "mobile", "teams", "security", "quotes", "orders", "payments", "money", "booking", "signatures", "punch_cards", "presence", "goals"]) {
      expect(LIVE_FEATURES.map((feature) => feature.key)).toContain(key);
    }
  });

  it("lists only what works today; what is on its way comes from the public roadmap list (owner, 12 November 2026)", () => {
    expect(LIVE_FEATURES.length).toBe(FEATURES.length);
  });

  it("explains each part in one short sentence", () => {
    for (const feature of FEATURES) {
      expect(feature.title.length).toBeGreaterThan(0);
      expect(feature.text.length).toBeLessThanOrEqual(110);
    }
  });

  it("1056 ב: the added capabilities are held by a plan, and NPS (sent to customers) shows only while a sender is ready", () => {
    for (const key of ["customer_portal", "group_classes", "booking_waitlist", "referral_links", "nps_surveys"]) {
      expect(FEATURES.some((f) => f.key === key), key).toBe(true);
      expect(SOLD_PLANS.some((plan) => (PLAN_VALUES[plan].features as Record<string, unknown>)[key] === true), key).toBe(true);
    }
    expect(FEATURES.filter((f) => f.needsSending).map((f) => f.key)).toEqual(["nps_surveys"]);
    expect(shownFeatures(true)).toHaveLength(LIVE_FEATURES.length);
    expect(shownFeatures(false).map((f) => f.key)).not.toContain("nps_surveys");
    for (const key of ["shared_inbox", "campaigns", "inbox", "ai"]) expect(FEATURES.some((f) => f.key === key), key).toBe(false);
  });
});

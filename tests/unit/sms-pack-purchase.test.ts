import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { SMS_PACKS } from "@/features/sms-balance/packs";
import { parseSmsPackQuote, SMS_PACK_SIZES, smsPurchaseBlockedText } from "@/features/sms-balance/purchase";
import { dbErrorMessage, GENERIC_ERROR } from "@/lib/errors";

// SMS-04 / BIL-13 (owner (510) א): buying an SMS pack from the plan screen.

describe("the pack quote", () => {
  it("parses only the database's own shape", () => {
    expect(parseSmsPackQuote(300, { allowed: true, pack: 300, net_agorot: 3500, vat_rate_bp: 1800, vat_agorot: 630, total_agorot: 4130 })).toEqual({
      pack: 300,
      ok: true,
      netAgorot: 3500,
      vatRateBp: 1800,
      vatAgorot: 630,
      totalAgorot: 4130,
    });
    // a total that is not net + VAT, another pack, not allowed
    expect(parseSmsPackQuote(300, { allowed: true, pack: 300, net_agorot: 3500, vat_rate_bp: 1800, vat_agorot: 630, total_agorot: 4000 })).toBeNull();
    expect(parseSmsPackQuote(300, { allowed: true, pack: 1000, net_agorot: 3500, vat_rate_bp: 1800, vat_agorot: 630, total_agorot: 4130 })).toBeNull();
    expect(parseSmsPackQuote(300, { allowed: false })).toBeNull();
    expect(parseSmsPackQuote(300, { allowed: true, refused: "billing:cancel_scheduled" })).toEqual({ pack: 300, ok: false, refused: "billing:cancel_scheduled" });
    expect(parseSmsPackQuote(300, { allowed: true, refused: "Not a code" })).toBeNull();
  });

  it("offers the sizes of SMS_PACKS, which the migration prices", () => {
    expect(SMS_PACK_SIZES).toEqual(SMS_PACKS.map((p) => p.segments));
    const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261006021385_sms_pack_purchase.sql"), "utf8");
    expect(sql).toContain("check (sms_pack is null or sms_pack in (300, 1000, 5000))");
  });

  it("says why the owner cannot buy, and nothing when buying is open", () => {
    const offers = [{ pack: 300, ok: true as const, netAgorot: 3500, vatRateBp: 1800, vatAgorot: 630, totalAgorot: 4130 }];
    expect(smsPurchaseBlockedText({ providerReady: true, owner: true, hasMethod: true, offers })).toBeNull();
    expect(smsPurchaseBlockedText({ providerReady: true, owner: false, hasMethod: true, offers })).toContain("הבעלים");
    expect(smsPurchaseBlockedText({ providerReady: true, owner: true, hasMethod: false, offers })).toContain("אמצעי תשלום");
    expect(smsPurchaseBlockedText({ providerReady: true, owner: true, hasMethod: true, offers: [{ pack: 300, ok: false, refused: "billing:cancel_scheduled" }] })).toContain("ביטול המנוי");
    expect(smsPurchaseBlockedText({ providerReady: false, owner: true, hasMethod: true, offers })).not.toBeNull();
    // review 6: no quote could be read: no buy button
    expect(smsPurchaseBlockedText({ providerReady: true, owner: true, hasMethod: true, offers: [] })).toContain("נסו שוב מאוחר יותר");
  });

  it("every refusal the purchase raises has a Hebrew message", () => {
    for (const hint of ["billing:sms_pack", "billing:sms_pack_closed", "billing:cancel_scheduled", "billing:no_method", "billing:busy", "billing:price_changed", "feature:sms"]) {
      expect(dbErrorMessage({ code: "P0001", hint, message: "x" }), hint).not.toBe(GENERIC_ERROR);
    }
  });
});

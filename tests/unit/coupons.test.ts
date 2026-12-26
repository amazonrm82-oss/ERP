import { describe, expect, it } from "vitest";

import { couponDiscountText } from "@/features/coupons/display";
import { couponSchema, normalizeCouponCode } from "@/features/coupons/schema";

const base = { code: "sale10", name: "מבצע", kind: "percent", value: "10", valid_from: "", valid_to: "", max_uses: "", is_active: "on", note: "" };

describe("DSC-03: the coupon form (mirrors public.coupons)", () => {
  it("upper-cases the code and reads a percent or an amount", () => {
    expect(normalizeCouponCode(" ab-1 ")).toBe("AB-1");
    expect(couponSchema.parse(base)).toMatchObject({ code: "SALE10", discount_bp: 1000, discount_agorot: null, max_uses: null, is_active: true });
    expect(couponSchema.parse({ ...base, kind: "amount", value: "50" })).toMatchObject({ discount_bp: null, discount_agorot: 5000 });
  });
  it("refuses a bad code, percent, uses or dates", () => {
    expect(couponSchema.safeParse({ ...base, code: "a" }).success).toBe(false);
    expect(couponSchema.safeParse({ ...base, code: "קוד" }).success).toBe(false);
    expect(couponSchema.safeParse({ ...base, value: "101" }).success).toBe(false);
    expect(couponSchema.safeParse({ ...base, max_uses: "0" }).success).toBe(false);
    expect(couponSchema.safeParse({ ...base, valid_from: "2026-02-01", valid_to: "2026-01-01" }).success).toBe(false);
  });
  it("shows the discount", () => {
    expect(couponDiscountText({ discountBp: 1250, discountAgorot: null })).toContain("12.5");
    expect(couponDiscountText({ discountBp: null, discountAgorot: 5000 })).toContain("50");
  });
});

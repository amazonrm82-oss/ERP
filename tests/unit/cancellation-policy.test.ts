import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { bookingPolicyFrom } from "@/features/booking/public";
import { cancellationPolicySchema, POLICY_ACTIONS, policyEventText, policyText, shekelsToAgorot } from "@/features/cancellation-policy/policy";
import { customerTexts } from "@/features/customer-locale/texts";
import { PLAN_CAPABILITIES } from "@/features/plans/capabilities";
import { PLAN_KEY_FALLBACK } from "@/lib/plan-keys";

const money = (a: number) => `${a / 100} ש"ח`;
const dir = path.join(process.cwd(), "supabase/migrations");
const migration = readFileSync(path.join(dir, readdirSync(dir).find((f) => f.endsWith("_cancellation_policy.sql")) as string), "utf8");

describe("PKG-04: the cancellation policy", () => {
  it("the event kinds and the actions mirror the table's check constraints", () => {
    expect(migration).toContain("check (kind in ('late_cancel', 'no_show', 'early_cancel', 'staff_cancel'))");
    const list = POLICY_ACTIONS.map((a) => `'${a}'`).join(", ");
    expect(migration).toContain(`late_cancel_action  text not null default 'none' check (late_cancel_action in (${list}))`);
    expect(migration).toContain(`no_show_action      text not null default 'none' check (no_show_action in (${list}))`);
  });

  it("the form: hours 1..168, a fee only as shekels, required by a fee action", () => {
    const base = { enabled: "on", late_hours: "24", late_cancel_action: "use_entry", no_show_action: "none", fee: "" };
    expect(cancellationPolicySchema.parse(base)).toEqual({ enabled: true, late_hours: 24, late_cancel_action: "use_entry", no_show_action: "none", fee_agorot: null });
    expect(cancellationPolicySchema.parse({ ...base, enabled: undefined, no_show_action: "fee", fee: "80.5" })).toMatchObject({ enabled: false, fee_agorot: 8050 });
    expect(cancellationPolicySchema.safeParse({ ...base, no_show_action: "fee" }).success).toBe(false);
    expect(cancellationPolicySchema.safeParse({ ...base, late_hours: "0" }).success).toBe(false);
    expect(cancellationPolicySchema.safeParse({ ...base, late_hours: "169" }).success).toBe(false);
    expect(cancellationPolicySchema.safeParse({ ...base, fee: "0.5" }).success).toBe(false);
    expect(cancellationPolicySchema.safeParse({ ...base, late_cancel_action: "charge" }).success).toBe(false);
    expect(shekelsToAgorot("1,200")).toBe(120000);
    expect(shekelsToAgorot("1.234")).toBeUndefined();
  });

  it("the words of the policy and of an event", () => {
    expect(policyText({ lateHours: 12, lateCancelAction: "use_entry", noShowAction: "fee", feeAgorot: 8000 }, money)).toEqual([
      "ביטול פחות מ-12 שעות לפני הפגישה: יורדת כניסה מהכרטיסייה.",
      'אי-הגעה: יש דמי ביטול של 80 ש"ח.',
    ]);
    const event = { id: "e", kind: "no_show" as const, action: "use_entry" as const, feeAgorot: null, depositKept: false, note: "no_card" as const, waivedAt: null, waiveReason: null, endedAt: null };
    expect(policyEventText(event, money)).toContain("אין לאיש הקשר כרטיסייה מתאימה");
    expect(policyEventText({ ...event, action: "fee", note: null, feeAgorot: 5000, depositKept: true }, money)).toContain("המקדמה ששולמה");
    expect(policyEventText({ ...event, kind: "early_cancel", action: "refund_deposit", note: null, feeAgorot: 5000 }, money)).toContain("להחזיר ללקוח");
    // delta item 1: an entry used and the paid deposit given back
    expect(policyEventText({ ...event, kind: "late_cancel", note: null, depositRefundAgorot: 5000 }, money)).toBe(
      'ביטול מאוחר: ירדה כניסה מהכרטיסייה לפי מדיניות הביטול. המקדמה ששולמה (50 ש"ח) מוחזרת ללקוח.',
    );
    // review item 2: a cancel by the business only ever returns a paid deposit
    expect(policyEventText({ ...event, kind: "staff_cancel", action: "refund_deposit", note: null, feeAgorot: 5000 }, money)).toBe("ביטול על ידי העסק: להחזיר ללקוח את המקדמה (50 ש\"ח).");
  });

  it("the public pages read only a well-formed policy", () => {
    expect(bookingPolicyFrom({ late_hours: 24, late_cancel: "fee", no_show: "use_entry", fee_agorot: 8000 })).toEqual({ lateHours: 24, lateCancel: "fee", noShow: "use_entry", feeAgorot: 8000 });
    expect(bookingPolicyFrom({ late_hours: 24, late_cancel: "fee", no_show: "none", fee_agorot: null })).toBeNull();
    expect(bookingPolicyFrom({ late_hours: 0, late_cancel: "use_entry", no_show: "none" })).toBeNull();
    expect(bookingPolicyFrom({ late_hours: 24, late_cancel: "none", no_show: "none" })).toBeNull();
    expect(bookingPolicyFrom({ late_hours: 24, late_cancel: "charge", no_show: "none" })).toBeNull();
    expect(bookingPolicyFrom(null)).toBeNull();
    for (const locale of ["he", "en"] as const) {
      const t = customerTexts(locale).booking;
      expect(t.policyLate(24, t.policyEntry)).toContain("24");
      expect(t.policyFee("X")).toContain("X");
    }
  });

  it("the key: off in the defaults, on the landing page since the plans hold it (owner (967) ב)", () => {
    expect(PLAN_KEY_FALLBACK.features).toMatchObject({ cancellation_policy: false });
    expect(PLAN_CAPABILITIES.find((c) => c.feature === "cancellation_policy")).toMatchObject({ built: true });
  });
});

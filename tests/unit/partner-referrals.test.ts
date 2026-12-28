import { describe, expect, it } from "vitest";

import { oauthCallbackPath, oauthSignupMetadata } from "@/features/auth/oauth-signup";
import { partnerLinkPath, signupClickHref, signupHrefWithPlan, signupHrefWithSource, signupPartnerCode } from "@/features/landing/measure";
import { partnerHomeFrom } from "@/features/partner-home/model";
import { partnerDays, partnerLabel, partnerOrgsFrom, partnerOrgStateText, partnersFrom } from "@/features/platform/partners";

// CHN-04: a partner's personal link carries its code (16 lowercase hex) through sign-up into the person's own metadata; the
// database honours it. Here: the shape, the link, the carriers and the platform screen's readers.

const CODE = "0123456789abcdef";

describe("partner referrals (CHN-04)", () => {
  it("the code's shape and the partner's link", () => {
    expect(signupPartnerCode(CODE)).toBe(CODE);
    expect(signupPartnerCode([CODE, "x"])).toBe(CODE);
    for (const bad of ["0123456789ABCDEF", "0123456789abcde", `${CODE}0`, "", null, 7]) expect(signupPartnerCode(bad)).toBeNull();
    expect(partnerLinkPath(CODE)).toBe(`/?ref=${CODE}`);
    expect(signupHrefWithSource("direct", null, CODE)).toBe(`/signup?src=direct&ref=${CODE}`);
    expect(signupHrefWithSource("direct")).toBe("/signup?src=direct");
  });

  it("Google sign-up carries the code, never for an invitation, never over a value already there", () => {
    expect(oauthCallbackPath("/", null, null, CODE)).toBe(`/auth/callback?ref=${CODE}`);
    expect(oauthCallbackPath("/invite/abc", null, null, CODE)).toBe("/auth/callback?next=%2Finvite%2Fabc");
    expect(oauthCallbackPath("/", null, null, "bad")).toBe("/auth/callback");
    const now = new Date("2026-12-27T10:00:00Z");
    const user = { created_at: "2026-12-27T09:59:40Z", identities: [{}], user_metadata: {} };
    expect(oauthSignupMetadata({ next: "/", source: null, plan: null, partner: CODE }, user, now)).toEqual({ signup_partner: CODE });
    expect(oauthSignupMetadata({ next: "/", source: null, plan: null, partner: CODE }, { ...user, user_metadata: { signup_partner: "fedcba9876543210" } }, now)).toBeNull();
    expect(oauthSignupMetadata({ next: "/invite/x", source: null, plan: null, partner: CODE }, user, now)).toBeNull();
  });

  it("the platform screen reads strictly", () => {
    expect(partnerLabel("  שותף   ראשון ")).toBe("שותף ראשון");
    expect(partnerLabel("")).toBeNull();
    expect(partnerLabel("א".repeat(81))).toBeNull();
    expect(partnerDays("")).toBe(0);
    expect(partnerDays("16")).toBe(16);
    expect(partnerDays("61")).toBeNull();
    expect(partnerDays("1.5")).toBeNull();
    const p = partnersFrom([
      { id: "00000000-0000-4000-8000-000000000001", code: CODE, label: "א", has_user: true, trial_extra_days: 16, active: true, created_at: "2026-12-27", orgs: 2, trial: 1, active_orgs: 1, closed: 0 },
    ]);
    expect(p?.[0]).toMatchObject({ code: CODE, hasUser: true, trialExtraDays: 16, activeOrgs: 1 });
    expect(partnersFrom([{ id: "x" }])).toBeNull();
    const o = partnerOrgsFrom([
      { id: "00000000-0000-4000-8000-000000000002", name: "עסק", status: "trial", deleted: false, subscription_status: "trialing", plan_key: "pro", trial_ends_at: null, trial_extra_days: 16, created_at: "2026-12-27" },
    ]);
    expect(partnerOrgStateText(o![0])).toBe("בתקופת ניסיון");
    expect(partnerOrgStateText({ status: "active", deleted: true })).toBe("נמחק");
  });

  it("owner (1006) ב: the landing page carries the code on to sign-up in its links, the old link still works", () => {
    expect(signupClickHref("direct", CODE)).toBe(`/go/signup?src=direct&ref=${CODE}`);
    expect(signupClickHref("direct", "BAD")).toBe("/go/signup?src=direct");
    expect(signupClickHref("direct")).toBe("/go/signup?src=direct");
    // a price card keeps the code beside its plan
    expect(signupHrefWithPlan(signupClickHref("direct", CODE), "pro")).toBe(`/go/signup?src=direct&ref=${CODE}&plan=pro`);
  });

  it("owner (1005) ב: the partner's own page reads strictly", () => {
    const home = partnerHomeFrom([
      {
        code: CODE, active: true, trial_extra_days: 7, created_at: "2026-12-28",
        orgs: [{ name: null, status: "trial", deleted: true, subscription_status: "trialing", plan_key: "pro", plan_name: "מקצועית", trial_ends_at: null, trial_extra_days: 7, created_at: "2026-12-28" }],
      },
    ]);
    expect(home?.[0]).toMatchObject({ code: CODE, trialExtraDays: 7, orgs: [{ name: null, deleted: true, planName: "מקצועית" }] });
    expect(partnerHomeFrom([{ code: "x" }])).toBeNull();
    expect(partnerHomeFrom([])).toEqual([]);
  });
});

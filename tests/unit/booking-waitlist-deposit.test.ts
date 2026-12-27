import { describe, expect, it } from "vitest";

import { bookingDepositFrom, confirmationFrom, manageDepositFrom, publicBookingFrom, waitlistReplyFrom } from "@/features/booking/public";
import { depositAgorotFrom } from "@/features/booking/schema";
import { customerTexts } from "@/features/customer-locale/texts";
import { PLAN_CAPABILITIES } from "@/features/plans/capabilities";
import { PLAN_KEY_FALLBACK } from "@/lib/plan-keys";

const page = {
  title: "תור",
  time_zone: "Asia/Jerusalem",
  today: "2026-12-26",
  last_day: "2027-01-09",
  from: "2026-12-26",
  meeting: { name: "שיעור", duration_minutes: 60 },
  slots: [],
};

describe("CAL-16: the booking page's waitlist and deposit", () => {
  it("the page answer: waitlist only when true, the deposit only as whole agorot above 0", () => {
    expect(publicBookingFrom(page)).toMatchObject({ waitlist: false, depositAgorot: null });
    expect(publicBookingFrom({ ...page, waitlist: true, deposit_agorot: 5000 })).toMatchObject({ waitlist: true, depositAgorot: 5000 });
    expect(publicBookingFrom({ ...page, waitlist: "yes", deposit_agorot: 12.5 })).toMatchObject({ waitlist: false, depositAgorot: null });
  });

  it("a booking's deposit and the personal page's deposit", () => {
    expect(bookingDepositFrom({ amount_agorot: 5000, state: "pending" })).toEqual({ amountAgorot: 5000, state: "pending" });
    expect(bookingDepositFrom({ amount_agorot: "5000", state: "not_made" })).toEqual({ amountAgorot: 5000, state: "not_made" });
    expect(bookingDepositFrom({ amount_agorot: 5000, state: "paid" })).toBeNull();
    expect(bookingDepositFrom(null)).toBeNull();
    expect(manageDepositFrom({ amount_agorot: 5000, state: "pending", pay_url: "https://pay.example.test/x" })).toEqual({
      amountAgorot: 5000,
      state: "pending",
      payUrl: "https://pay.example.test/x",
    });
    // only an https page, and only while pending
    expect(manageDepositFrom({ amount_agorot: 5000, state: "pending", pay_url: "javascript:alert(1)" })?.payUrl).toBeNull();
    expect(manageDepositFrom({ amount_agorot: 5000, state: "paid", pay_url: "https://pay.example.test/x" })?.payUrl).toBeNull();
    expect(manageDepositFrom({ amount_agorot: 5000, state: "other" })).toBeNull();
    const booked = { status: "booked", starts_at: "2026-12-29T09:00:00Z", ends_at: "2026-12-29T10:00:00Z", time_zone: "UTC", meeting: { name: "שיעור" } };
    expect(confirmationFrom(booked)?.deposit).toBeNull();
    expect(confirmationFrom({ ...booked, deposit: { amount_agorot: 5000, state: "pending" } })?.deposit).toEqual({ amountAgorot: 5000, state: "pending" });
  });

  it("a waitlist reply", () => {
    expect(waitlistReplyFrom({ status: "waitlisted", wanted_on: "2026-12-29" })).toEqual({ wantedOn: "2026-12-29" });
    expect(waitlistReplyFrom({ status: "spam" })).toBeNull();
    expect(waitlistReplyFrom({ status: "waitlisted", wanted_on: "tomorrow" })).toBeNull();
  });

  it("the deposit field: shekels to agorot, empty = none, out of range refused", () => {
    expect(depositAgorotFrom("")).toBeNull();
    expect(depositAgorotFrom("150")).toBe(15000);
    expect(depositAgorotFrom("150.5")).toBe(15050);
    expect(depositAgorotFrom("1,000.25")).toBe(100025);
    expect(depositAgorotFrom("0.5")).toBeUndefined();
    expect(depositAgorotFrom("100001")).toBeUndefined();
    expect(depositAgorotFrom("12.345")).toBeUndefined();
    expect(depositAgorotFrom("-5")).toBeUndefined();
  });

  it("both languages carry the new words", () => {
    for (const locale of ["he", "en"] as const) {
      const t = customerTexts(locale);
      expect(t.booking.waitlistSubmit.length).toBeGreaterThan(0);
      expect(t.booking.deposit("₪50")).toContain("₪50");
      expect(t.manage.depositPay.length).toBeGreaterThan(0);
    }
  });

  it("the two keys: off in the defaults; the waitlist on the landing page (owner (967) ב), the deposit not while payment links wait", () => {
    expect(PLAN_KEY_FALLBACK.features).toMatchObject({ booking_waitlist: false, booking_deposits: false });
    expect(PLAN_CAPABILITIES.find((c) => c.feature === "booking_waitlist")).toMatchObject({ built: true });
    expect(PLAN_CAPABILITIES.find((c) => c.feature === "booking_deposits")).toMatchObject({ built: false });
  });
});

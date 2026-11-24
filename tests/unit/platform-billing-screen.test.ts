import { describe, expect, it } from "vitest";

import { billingFilters, billingHref, businessBillingNotes, parseBillingBusinesses, parseBillingRequests } from "@/features/platform/billing-screen";
import { ACTION_LABELS } from "@/features/platform/labels";
import { ADMIN_NAV } from "@/features/platform/nav";

const ORG = "3047aebb-1e62-4c69-b9bb-1d2bf4d0c388";

// ADM-02: the platform billing screen's filters, links and answers.
describe("platform billing screen", () => {
  it("reads only known filters from the address", () => {
    expect(billingFilters({})).toEqual({ view: "requests", status: null, purpose: null, invoiceStatus: null, state: null, org: null });
    expect(billingFilters({ status: "unrecorded", purpose: "renewal", org: ORG.toUpperCase() })).toMatchObject({ status: "unrecorded", purpose: "renewal", org: ORG });
    expect(billingFilters({ status: "refunded", purpose: "x", org: "not-a-uuid" })).toMatchObject({ status: null, purpose: null, org: null });
    expect(billingFilters({ view: "invoices", status: "pending", org: ORG })).toMatchObject({ view: "invoices", invoiceStatus: "pending", status: null, org: ORG });
    expect(billingFilters({ view: "invoices", status: "unrecorded" }).invoiceStatus).toBeNull();
    // the business list defaults to what needs staff; "all" lists every business with billing
    expect(billingFilters({ view: "businesses" }).state).toBe("attention");
    expect(billingFilters({ view: "businesses", state: "all" }).state).toBeNull();
    expect(billingFilters({ view: "businesses", state: "our_stop", org: ORG })).toMatchObject({ state: "our_stop", org: null });
    expect(billingFilters({ view: "nope" }).view).toBe("requests");
  });

  it("links keep only what is set", () => {
    expect(billingHref({})).toBe("/admin/billing");
    expect(billingHref({ view: "requests", status: "failed", org: ORG })).toBe(`/admin/billing?status=failed&org=${ORG}`);
    expect(billingHref({ view: "invoices", invoiceStatus: "issued", status: "failed", org: ORG })).toBe(`/admin/billing?view=invoices&status=issued&org=${ORG}`);
    expect(billingHref({ view: "businesses", state: "all", org: ORG })).toBe("/admin/billing?view=businesses&state=all");
    for (const href of [billingHref({ status: "paid" }), billingHref({ view: "businesses", state: "failing" })]) {
      const params = Object.fromEntries(new URL(href, "https://x.invalid").searchParams);
      expect(billingHref(billingFilters(params))).toBe(href);
    }
  });

  it("parses the answers and refuses a malformed one", () => {
    expect(parseBillingRequests({ items: [], more: false, counts: { total: 0 } })).toEqual({ items: [], more: false, counts: { total: 0 } });
    expect(parseBillingRequests({ items: [{ id: 1 }], more: false })).toBeNull();
    expect(parseBillingBusinesses(null)).toBeNull();
  });

  it("names what a business's billing needs", () => {
    const b = {
      organization_id: ORG,
      business: "עסק",
      org_status: "read_only",
      deleted: false,
      plan_key: "pro",
      subscription_status: "active",
      billing_cycle: "monthly",
      seats: 3,
      period_end: null,
      cancel_at_period_end: false,
      has_method: true,
      method_expired: false,
      next: null,
      open_charge: "unrecorded",
      failed_tries: 2,
      our_stop: false,
      payment_closed_at: "2026-11-20T00:00:00Z",
      invoices_pending: 0,
      last_paid_at: null,
      cancel_stopped: false,
    };
    expect(businessBillingNotes(b)).toEqual(["יש חיוב בבדיקה מול ספק הסליקה", "החיוב סגר את העסק לקריאה בלבד", "ניסיונות חידוש שלא עברו במחזור הנוכחי: 2 מתוך 3"]);
    expect(businessBillingNotes({ ...b, open_charge: null, failed_tries: 0, payment_closed_at: null, has_method: false })).toEqual(["אין אמצעי תשלום שמור"]);
  });

  it("is in the panel's menu, and its reads have log labels", () => {
    expect(ADMIN_NAV.some((item) => item.href === "/admin/billing")).toBe(true);
    for (const action of ["billing.requests_read", "billing.invoices_read", "billing.businesses_read"]) expect(ACTION_LABELS[action]).toBeTruthy();
  });
});

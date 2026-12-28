import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { AgencyReportView } from "@/features/agency-reports/components/agency-report-view";
import {
  agencyReportMonths,
  agencyReportsFrom,
  agencyReportStateText,
  AGENCY_REPORT_TOKEN,
  monthText,
  publicAgencyReportFrom,
  publicAgencyReportPath,
  roasOf,
} from "@/features/agency-reports/public";

// CHN-02: the monthly report's page reads the stored snapshot only (ADS-06's shape plus the month and the approval day), and
// refuses any other shape.

const answer = (extra: Record<string, unknown> = {}) => ({
  business: { display_name: "סוכנות" },
  brand: { logo: null, color: "#336699" },
  built_with: true,
  currency: "ILS",
  month: "2026-11-01",
  period: { from: "2026-11-01", to: "2026-11-30" },
  taken_on: "2026-12-01",
  approved_on: "2026-12-02",
  expires_on: "2027-03-02",
  totals: { leads: 4, relevant: 1, deals: 1, revenue: 500000 },
  campaigns: [{ campaign: "חורף", leads: 4, relevant: 1, deals: 1, revenue: 500000 }],
  ads: [],
  platforms: [{ platform: "meta", leads: 4, relevant: 1, deals: 1, revenue: 500000 }],
  ...extra,
});
const costs = { cost: 100000, cost_per_lead: 25000, cost_per_relevant: 100000, cost_per_deal: 100000, roi: 4 };

describe("the monthly report to a client (CHN-02)", () => {
  it("the token, the address and the months", () => {
    expect(AGENCY_REPORT_TOKEN.test("A".repeat(64))).toBe(true);
    expect(AGENCY_REPORT_TOKEN.test("A".repeat(63))).toBe(false);
    expect(publicAgencyReportPath("x")).toBe("/f/agency/x");
    expect(monthText("2026-11-01")).toBe("נובמבר 2026");
    const months = agencyReportMonths("2026-01-15", 3);
    expect(months).toEqual(["2026-01-01", "2025-12-01", "2025-11-01", "2025-10-01"]);
    expect(agencyReportMonths("2026-12-27")).toHaveLength(37);
  });

  it("reads the answer, with the month and the approval day; refuses an extra key", () => {
    const r = publicAgencyReportFrom(answer());
    expect(r).toMatchObject({ month: "2026-11-01", approvedOn: "2026-12-02", business: "סוכנות", costsShown: false, roas: null });
    expect(publicAgencyReportFrom(answer({ secret: 1 }))).toBeNull();
    expect(publicAgencyReportFrom(answer({ month: "nope" }))).toBeNull();
    // the preview's status only for the preview
    expect(publicAgencyReportFrom(answer({ status: "draft" }))).toBeNull();
    expect(publicAgencyReportFrom(answer({ status: "draft", approved_on: null, expires_on: null }), true)).toMatchObject({ status: "draft", expiresOn: "2026-11-30" });
    expect(publicAgencyReportFrom(answer({ status: "discarded" }), true)).toBeNull();
  });

  it("return on ad spend only with costs", () => {
    expect(roasOf(500000, 100000)).toBe(5);
    expect(roasOf(500000, 0)).toBeNull();
    expect(roasOf(500000, null)).toBeNull();
    const withCosts = answer({
      costs_shown: true,
      totals: { leads: 4, relevant: 1, deals: 1, revenue: 500000, ...costs },
      campaigns: [{ campaign: "חורף", leads: 4, relevant: 1, deals: 1, revenue: 500000, ...costs }],
      platforms: [{ platform: "meta", leads: 4, relevant: 1, deals: 1, revenue: 500000, ...costs }],
    });
    const r = publicAgencyReportFrom(withCosts)!;
    expect(r.roas).toBe(5);
    const html = renderToStaticMarkup(createElement(AgencyReportView, { report: r }));
    expect(html).toContain("ROAS");
    const plain = renderToStaticMarkup(createElement(AgencyReportView, { report: publicAgencyReportFrom(answer())! }));
    expect(plain).not.toContain("ROAS");
    expect(plain).toContain("אושר לשליחה ב-");
  });

  it("the staff list", () => {
    const rows = agencyReportsFrom([
      {
        id: "00000000-0000-4000-8000-000000000001",
        month: "2026-11-01",
        period_from: "2026-11-01",
        period_to: "2026-11-30",
        status: "draft",
        costs: true,
        created_at: "2026-12-01T10:00:00Z",
        approved_at: null,
        expires_at: null,
        revoked: false,
        usable: false,
        reason: null,
      },
    ]);
    expect(rows?.[0]).toMatchObject({ status: "draft", costs: true });
    expect(agencyReportStateText(rows![0])).toBe("טיוטה, מחכה לאישור");
    expect(agencyReportStateText({ status: "approved", usable: false, reason: "revoked" })).toBe("אושר · הקישור בוטל");
    expect(agencyReportsFrom([{ id: "x" }])).toBeNull();
  });
});

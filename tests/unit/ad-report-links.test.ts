import { describe, expect, it } from "vitest";

import { AD_REPORT_LINK_TOKEN, adReportLinksFrom, NO_AD, NO_CAMPAIGN, publicAdReportFrom, publicAdReportPath, relevantRate } from "@/features/ad-report-links/public";

// ADS-06 (owner (790) א): the shared lead quality report's page reads the stored snapshot only, and refuses any other shape.

const TOKEN = "A".repeat(32) + "b-_9".repeat(8);
const answer = () => ({
  business: { display_name: "עסק הדוח" },
  brand: { logo: null, color: "#336699" },
  built_with: true,
  currency: "ILS",
  period: { from: "2026-11-01", to: "2026-11-30" },
  taken_on: "2026-12-01",
  expires_on: "2027-03-01",
  totals: { leads: 4, relevant: 1, deals: 1, revenue: 500000 },
  campaigns: [
    { campaign: "חורף", leads: 3, relevant: 1, deals: 1, revenue: 500000 },
    { campaign: null, leads: 1, relevant: 0, deals: 0, revenue: 0 },
  ],
  ads: [{ campaign: "חורף", ad: null, leads: 3, relevant: 1, deals: 1, revenue: 500000 }],
  platforms: [{ platform: "meta", leads: 4, relevant: 1, deals: 1, revenue: 500000 }],
});

describe("the shared lead quality report (ADS-06)", () => {
  it("the token and the page's address", () => {
    expect(AD_REPORT_LINK_TOKEN.test(TOKEN)).toBe(true);
    expect(AD_REPORT_LINK_TOKEN.test(TOKEN.slice(1))).toBe(false);
    expect(AD_REPORT_LINK_TOKEN.test(`${TOKEN.slice(1)}/`)).toBe(false);
    expect(publicAdReportPath(TOKEN)).toBe(`/f/ads/${TOKEN}`);
  });

  it("shapes the snapshot for the page", () => {
    const r = publicAdReportFrom(answer());
    expect(r).not.toBeNull();
    expect(r!.business).toBe("עסק הדוח");
    expect(r!.totals).toEqual({ leads: 4, relevant: 1, deals: 1, revenue: 500000, relevantRate: 25 });
    expect(r!.campaigns.map((c) => c.label)).toEqual(["חורף", NO_CAMPAIGN]);
    expect(r!.campaigns[1].relevantRate).toBe(0);
    expect(r!.ads[0].label).toBe(`חורף · ${NO_AD}`);
    expect(r!.platforms[0].label).toBe("Meta");
    // keys for the page only, never an id
    expect(new Set([...r!.campaigns, ...r!.ads, ...r!.platforms].map((x) => x.key)).size).toBe(4);
  });

  it("refuses any other shape: an extra key (an id, a name, a cost), a negative or broken number, an unknown platform", () => {
    const bad: Array<(a: ReturnType<typeof answer>) => unknown> = [
      (a) => ({ ...a, lead_id: "x" }),
      (a) => ({ ...a, campaigns: [{ ...a.campaigns[0], cost: 5 }] }),
      (a) => ({ ...a, ads: [{ ...a.ads[0], email: "a@b.c" }] }),
      (a) => ({ ...a, business: { display_name: "x", id: "y" } }),
      (a) => ({ ...a, totals: { ...a.totals, leads: -1 } }),
      (a) => ({ ...a, totals: { ...a.totals, revenue: 1.5 } }),
      (a) => ({ ...a, platforms: [{ ...a.platforms[0], platform: "tiktok" }] }),
      (a) => ({ ...a, period: { from: "yesterday", to: "2026-11-30" } }),
      () => ({ rate_limited: true }),
      () => null,
    ];
    for (const change of bad) expect(publicAdReportFrom(change(answer()))).toBeNull();
  });

  it("the relevant rate has one decimal and is empty without leads", () => {
    expect(relevantRate(1, 3)).toBe(33.3);
    expect(relevantRate(0, 0)).toBeNull();
  });

  it("reads the staff list", () => {
    const list = adReportLinksFrom([
      {
        id: "11111111-1111-4111-8111-111111111111",
        period_from: "2026-11-01",
        period_to: "2026-11-30",
        created_at: "2026-12-01T10:00:00+00:00",
        expires_at: "2027-03-01T10:00:00+00:00",
        usable: false,
        reason: "expired",
      },
    ]);
    expect(list).toEqual([
      {
        id: "11111111-1111-4111-8111-111111111111",
        periodFrom: "2026-11-01",
        periodTo: "2026-11-30",
        createdAt: "2026-12-01T10:00:00+00:00",
        expiresAt: "2027-03-01T10:00:00+00:00",
        usable: false,
        reason: "expired",
      },
    ]);
    expect(adReportLinksFrom([{ id: "x" }])).toBeNull();
  });
});

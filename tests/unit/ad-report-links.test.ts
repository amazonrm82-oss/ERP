import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { AdReportView } from "@/features/ad-report-links/components/ad-report-view";
import {
  AD_REPORT_LINK_DAYS,
  AD_REPORT_LINK_DEFAULT_DAYS,
  AD_REPORT_LINK_TOKEN,
  adReportLinksFrom,
  cutLabel,
  NO_AD,
  NO_CAMPAIGN,
  publicAdReportFrom,
  publicAdReportPath,
  relevantRate,
} from "@/features/ad-report-links/public";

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

  it("(798) ב: the cost keys are read when the snapshot holds them, on every row or on none", () => {
    const costs = { cost: 100000, cost_per_lead: 25000, cost_per_deal: null, roi: 4 };
    const a = answer();
    const withCosts = {
      ...a,
      costs_shown: true,
      totals: { ...a.totals, ...costs },
      campaigns: a.campaigns.map((c) => ({ ...c, cost: null, cost_per_lead: null, cost_per_deal: null, roi: null })),
    };
    const r = publicAdReportFrom(withCosts);
    expect(r).not.toBeNull();
    expect(r!.costsShown).toBe(true);
    expect(r!.totals.costs).toEqual({ cost: 100000, costPerLead: 25000, costPerDeal: null, roiPercent: 400 });
    expect(r!.campaigns[0].costs).toEqual({ cost: null, costPerLead: null, costPerDeal: null, roiPercent: null });
    // without costs: no cost on any row
    expect(publicAdReportFrom(answer())!.totals.costs).toBeUndefined();
    // costs on some rows only, or a flag that does not match, or a broken figure: refused
    expect(publicAdReportFrom({ ...withCosts, costs_shown: undefined })).toBeNull();
    expect(publicAdReportFrom({ ...withCosts, costs_shown: false })).toBeNull();
    // 021541's shape (no costs_shown key) reads as no costs
    expect(publicAdReportFrom(answer())!.costsShown).toBe(false);
    expect(publicAdReportFrom({ ...withCosts, campaigns: a.campaigns })).toBeNull();
    expect(publicAdReportFrom({ ...withCosts, totals: { ...withCosts.totals, cost: -1 } })).toBeNull();
    expect(publicAdReportFrom({ ...withCosts, totals: { ...withCosts.totals, roi: -2 } })).toBeNull();
    expect(publicAdReportFrom({ ...withCosts, totals: { ...withCosts.totals, cost_per_relevant: 1 } })).toBeNull();
    // costs never on the ad rows
    expect(publicAdReportFrom({ ...withCosts, ads: [{ ...a.ads[0], cost: 1 }] })).toBeNull();
    // a 021542 snapshot (costs on the totals and campaigns only, no cost per relevant lead) still reads
    expect(r!.relevantCostShown).toBe(false);
    expect(r!.platformCostsShown).toBe(false);
    expect(r!.totals.costs).not.toHaveProperty("costPerRelevant");
    // the page shows the cost columns only when present
    const html = renderToStaticMarkup(createElement(AdReportView, { report: r! }));
    expect(html).toContain("החזר על ההשקעה");
    expect(renderToStaticMarkup(createElement(AdReportView, { report: publicAdReportFrom(answer())! }))).not.toContain("החזר על ההשקעה");
  });

  it("(804) ב, (805) ב: the cost per platform and per relevant lead, only in a snapshot with costs, never per ad", () => {
    const costs = { cost: 100000, cost_per_lead: 25000, cost_per_relevant: 100000, cost_per_deal: null, roi: 4 };
    const none = { cost: null, cost_per_lead: null, cost_per_relevant: null, cost_per_deal: null, roi: null };
    const a = answer();
    const withCosts = {
      ...a,
      costs_shown: true,
      totals: { ...a.totals, ...costs },
      campaigns: a.campaigns.map((c) => ({ ...c, ...none })),
      platforms: [
        { platform: "google", leads: 0, relevant: 0, deals: 0, revenue: 0, ...none, cost: 30000, roi: -1 },
        { ...a.platforms[0], ...costs },
        { platform: "other", leads: 2, relevant: 0, deals: 0, revenue: 0, ...none },
      ],
    };
    const r = publicAdReportFrom(withCosts);
    expect(r).not.toBeNull();
    expect(r!.relevantCostShown).toBe(true);
    expect(r!.platformCostsShown).toBe(true);
    expect(r!.totals.costs).toEqual({ cost: 100000, costPerLead: 25000, costPerRelevant: 100000, costPerDeal: null, roiPercent: 400 });
    expect(r!.platforms.map((p) => p.label)).toEqual(["Google", "Meta", "אחר"]);
    expect(r!.platforms[1].costs).toEqual({ cost: 100000, costPerLead: 25000, costPerRelevant: 100000, costPerDeal: null, roiPercent: 400 });
    expect(r!.platforms[0].costs).toMatchObject({ cost: 30000, costPerLead: null, roiPercent: -100 });
    const html = renderToStaticMarkup(createElement(AdReportView, { report: r! }));
    expect(html).toContain("עלות לליד רלוונטי");
    // platform costs without the costs flag, on some platforms only, or the relevant cost on some rows only: refused
    expect(publicAdReportFrom({ ...a, platforms: [{ ...a.platforms[0], ...costs }] })).toBeNull();
    expect(publicAdReportFrom({ ...withCosts, platforms: [withCosts.platforms[1], a.platforms[0]] })).toBeNull();
    expect(publicAdReportFrom({ ...withCosts, campaigns: a.campaigns.map((c) => ({ ...c, cost: null, cost_per_lead: null, cost_per_deal: null, roi: null })) })).toBeNull();
    // never per ad
    expect(publicAdReportFrom({ ...withCosts, ads: [{ ...a.ads[0], ...costs }] })).toBeNull();
    // a snapshot without costs shows neither
    const plain = renderToStaticMarkup(createElement(AdReportView, { report: publicAdReportFrom(answer())! }));
    expect(plain).not.toContain("עלות");
  });

  it("(797) א: a label is cut to 80 characters and shown as plain text only, never a link", () => {
    expect(cutLabel("א".repeat(120))).toBe("א".repeat(80));
    expect(cutLabel("😀".repeat(90))).toBe("😀".repeat(80));
    const a = answer();
    const r = publicAdReportFrom({
      ...a,
      campaigns: [{ ...a.campaigns[0], campaign: "https://x.y" }, { ...a.campaigns[1], campaign: "<a href=\"https://evil\">x</a>" }],
      ads: [{ ...a.ads[0], ad: "ב".repeat(150) }],
    });
    expect(r).not.toBeNull();
    expect(r!.ads[0].label).toBe(`חורף · ${"ב".repeat(80)}`);
    const html = renderToStaticMarkup(createElement(AdReportView, { report: r! }));
    expect(html).toContain("https://x.y");
    expect(html).not.toMatch(/<a[\s>]/);
    expect(html).not.toMatch(/href="/);
    expect(html).toContain("&lt;a href=");
  });

  it("(799) ג: a link lives 30, 90 or 365 days, 90 by default", () => {
    expect([...AD_REPORT_LINK_DAYS]).toEqual([30, 90, 365]);
    expect(AD_REPORT_LINK_DEFAULT_DAYS).toBe(90);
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

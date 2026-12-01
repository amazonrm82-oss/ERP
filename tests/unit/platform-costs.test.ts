import { describe, expect, it } from "vitest";

import { agorotToShekelText, costText, monthParam, parseOrgCosts, parseShekelPrice, previousMonth, quantityText, rowCostText } from "@/features/platform/costs";

// ADM-07: the owner's price input, the month parameter and the wording of a cost.
describe("ADM-07 costs", () => {
  it("reads a price in shekels into agorot without floating point", () => {
    expect(parseShekelPrice("")).toEqual({ ok: true, agorot: null });
    expect(parseShekelPrice("0.055")).toEqual({ ok: true, agorot: 5.5 });
    expect(parseShekelPrice("1,5")).toEqual({ ok: true, agorot: 150 });
    expect(parseShekelPrice("₪ 12")).toEqual({ ok: true, agorot: 1200 });
    expect(parseShekelPrice("0.000001")).toEqual({ ok: true, agorot: 0.0001 });
    expect(parseShekelPrice("1000000")).toEqual({ ok: true, agorot: 100_000_000 });
    for (const bad of ["-1", "abc", "1.0000001", "1000001", "1e3", "1.2.3"]) expect(parseShekelPrice(bad), bad).toEqual({ ok: false });
  });

  it("shows a stored price in shekels", () => {
    expect(agorotToShekelText(null)).toBe("");
    expect(agorotToShekelText(5.5)).toBe("0.055");
    expect(agorotToShekelText(150)).toBe("1.5");
  });

  it("takes only a month from 2026 up to this month", () => {
    expect(monthParam("2026-05", "2026-12")).toBe("2026-05");
    expect(monthParam("2027-01", "2026-12")).toBe("2026-12");
    expect(monthParam("2025-12", "2026-12")).toBe("2026-12");
    expect(monthParam("2026-13", "2026-12")).toBe("2026-12");
    expect(previousMonth("2027-01")).toBe("2026-12");
    expect(previousMonth("2026-10")).toBe("2026-09");
  });

  it("words usage and cost", () => {
    expect(quantityText("ai_credit", null)).toBe("אין נתונים");
    expect(quantityText("storage_gb_month", 1024 ** 3 * 1.5)).toBe("1.5 GB");
    expect(costText({ quantity: 10, costAgorot: null }, false)).toBe("אין מחיר");
    expect(costText({ quantity: 0, costAgorot: null }, false)).toBe("—");
    expect(costText({ quantity: null, costAgorot: null }, true)).toBe("—");
  });

  it("parses the database's answer", () => {
    expect(parseOrgCosts(null)).toBeNull();
    const c = parseOrgCosts({
      month: "2026-11-01",
      total: 1,
      rows: [{ id: "a", name: "עסק", sms: { quantity: 3, cost_agorot: 18 }, ai: { quantity: null, cost_agorot: null }, missing_prices: ["storage_gb_month", "x"], cost_agorot: 18, paid_net_agorot: 100, margin_agorot: 82 }],
    });
    expect(c?.rows[0].sms).toEqual({ quantity: 3, costAgorot: 18 });
    expect(c?.rows[0].missingPrices).toEqual(["storage_gb_month"]);
    expect(c?.rows[0].marginAgorot).toBe(82);
  });

  it("reads the months of one business, pending invoices and the next page", () => {
    const row = (id: string, missing: string[]) => ({ id, name: id, cost_agorot: 52, missing_prices: missing, pending_net_agorot: 3500, pending_invoices: 1 });
    const c = parseOrgCosts({
      month: "2026-12-01",
      total: 250,
      offset: 100,
      next_offset: 200,
      months: [{ month: "2026-12-01", rows: [row("a", [])] }, { month: "2026-11-01", rows: [row("a", ["sms_segment"])] }],
    });
    expect(c?.months.map((m) => m.month)).toEqual(["2026-12-01", "2026-11-01"]);
    expect(c?.rows[0].pendingNetAgorot).toBe(3500);
    expect(c?.nextOffset).toBe(200);
    expect(c?.offset).toBe(100);
    expect(rowCostText(c!.months[1].rows[0])).toBe("חסר מחיר");
    expect(rowCostText(c!.months[0].rows[0])).not.toBe("חסר מחיר");
    expect(parseOrgCosts({ month: "2026-12-01", rows: [] })?.nextOffset).toBeNull();
  });
});

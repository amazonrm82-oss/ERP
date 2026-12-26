import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  COMMISSION_BASES,
  COMMISSION_KINDS,
  kindFitsBasis,
  monthStart,
  percentToBp,
  planTakesRules,
  shekelsToAgorot,
  shiftMonth,
  statementRows,
  tiersOk,
  type CommissionStatement,
} from "@/features/commissions/model";

const migration = () => {
  const dir = join(process.cwd(), "supabase/migrations");
  return readFileSync(join(dir, readdirSync(dir).find((f) => f.endsWith("_commissions.sql")) as string), "utf8");
};

describe("commissions (CMS-01 .. CMS-05)", () => {
  it("the closed lists equal the check constraints", () => {
    const sql = migration();
    const basis = /basis\s+text not null check \(basis in \(([^)]*)\)\)/.exec(sql)?.[1] ?? "";
    const kind = /kind\s+text not null check \(kind in \(([^)]*)\)\)/.exec(sql)?.[1] ?? "";
    expect([...basis.matchAll(/'([a-z_]+)'/g)].map((m) => m[1])).toEqual([...COMMISSION_BASES]);
    expect([...kind.matchAll(/'([a-z_]+)'/g)].map((m) => m[1])).toEqual([...COMMISSION_KINDS]);
  });

  it("profit and fixed amounts live only on won deals; rules only on percent plans of won deals", () => {
    expect(kindFitsBasis("percent_profit", "payment")).toBe(false);
    expect(kindFitsBasis("fixed_per_deal", "document")).toBe(false);
    expect(kindFitsBasis("tiers", "payment")).toBe(true);
    expect(planTakesRules("percent_profit", "won_deal")).toBe(true);
    expect(planTakesRules("tiers", "won_deal")).toBe(false);
    expect(planTakesRules("percent_revenue", "document")).toBe(false);
  });

  it("reads percents, shekels, months and tiers as the database does", () => {
    expect(percentToBp("12.5")).toBe(1250);
    expect(percentToBp("100")).toBe(10000);
    expect(percentToBp("100.01")).toBeNull();
    expect(percentToBp("-1")).toBeNull();
    expect(shekelsToAgorot("1,250.50")).toBe(125050);
    expect(shekelsToAgorot("abc")).toBeNull();
    expect(monthStart("2026-12")).toBe("2026-12-01");
    expect(monthStart("2026-13")).toBeNull();
    expect(shiftMonth("2026-01-01", -1)).toBe("2025-12-01");
    expect(shiftMonth("2026-12-01", 1)).toBe("2027-01-01");
    expect(tiersOk([{ from_agorot: 0, rate_bp: 100 }, { from_agorot: 50000, rate_bp: 500 }])).toBe(true);
    expect(tiersOk([{ from_agorot: 10, rate_bp: 100 }])).toBe(false);
    expect(tiersOk([{ from_agorot: 0, rate_bp: 100 }, { from_agorot: 0, rate_bp: 200 }])).toBe(false);
  });

  it("an export holds no basis or rate the statement does not carry", () => {
    const statement: CommissionStatement = {
      status: "open",
      plan: { name: "רווח", basis: "won_deal", kind: "percent_profit" },
      items: [{ key: "deal:1", kind: "deal", id: "1", label: "עסקה", date: "2026-11-02", revenue_agorot: 25000, share_bp: 10000, amount_agorot: 2400 }],
      adjustments: [{ month: "2026-10-01", key: "deal:2", kind: "deal", reason: "removed", amount_agorot: -700 }],
      items_agorot: 2400,
      adjustments_agorot: -700,
      total_agorot: 1700,
      month_ended: true,
      may_approve: false,
      costs_shown: false,
      costs_pending: false,
      costs_partial: false,
    };
    const rows = statementRows(statement);
    expect(rows[1]).toEqual(["שורה", "עסקה: עסקה", "2026-11-02", "250.00", "", "", "100%", "24.00"]);
    expect(rows[2][0]).toBe("קיזוז");
    expect(rows[2][7]).toBe("-7.00");
    expect(rows.at(-1)?.[7]).toBe("17.00");
  });
});

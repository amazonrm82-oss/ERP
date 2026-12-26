import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { FORECAST_CATEGORIES, leaderboardPeriod, leaderboardSchema, leaderboardTotals } from "@/features/forecast-categories/categories";

const migration = () => {
  const dir = join(process.cwd(), "supabase/migrations");
  const file = readdirSync(dir).find((name) => name.endsWith("_forecast_categories.sql"));
  return readFileSync(join(dir, file as string), "utf8");
};

describe("forecast categories and the leaderboard (GOL-05)", () => {
  it("the categories equal the deals constraint", () => {
    const list = /forecast_category in \(([^)]*)\)/.exec(migration())?.[1] ?? "";
    expect(list.split(",").map((v) => v.trim().replace(/'/g, ""))).toEqual([...FORECAST_CATEGORIES]);
  });

  it("reads the period, defaulting to the month", () => {
    expect(leaderboardPeriod("quarter")).toBe("quarter");
    expect(leaderboardPeriod("week")).toBe("month");
    expect(leaderboardPeriod(undefined)).toBe("month");
  });

  it("parses the answer and sums the board", () => {
    const row = { owner_id: "u", name: "דנה", won_deals: 2, won_amount: 500, commit_amount: 100, likely_amount: 50, possible_amount: 10, open_deals: 3 };
    const board = leaderboardSchema.parse({ allowed: true, period: "month", period_start: "2026-12-01", period_end: "2026-12-31", partial: false, rows: [row, { ...row, owner_id: null, name: null }] });
    expect(board.allowed).toBe(true);
    if (!board.allowed) return;
    expect(leaderboardTotals(board.rows)).toEqual({ won_deals: 4, won_amount: 1000, commit_amount: 200, likely_amount: 100, possible_amount: 20 });
    expect(leaderboardSchema.parse({ allowed: false })).toEqual({ allowed: false });
    expect(() => leaderboardSchema.parse({ allowed: true, rows: [] })).toThrow();
  });
});

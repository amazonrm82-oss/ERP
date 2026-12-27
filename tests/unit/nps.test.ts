import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { NPS_INTERVAL_DEFAULT, NPS_INTERVAL_MAX, NPS_MIN_RESPONSES, npsGroup, npsScoreSchema, npsSettingsSchema, npsValue, parseNpsReport, parseNpsSummary } from "@/features/nps/nps";

const dir = join(__dirname, "../../supabase/migrations");
const SQL = readFileSync(join(dir, readdirSync(dir).find((f) => f.endsWith("_nps_surveys.sql"))!), "utf8");

// RET-03: the NPS rules the screens share with public.report_nps
describe("NPS (RET-03)", () => {
  it("groups and the NPS number", () => {
    expect([0, 6, 7, 8, 9, 10].map(npsGroup)).toEqual(["detractor", "detractor", "passive", "passive", "promoter", "promoter"]);
    expect(npsValue(2, 2, 5)).toBe(0);
    expect(npsValue(3, 1, 5)).toBe(40);
    expect(npsValue(3, 1, 4)).toBeNull();
  });

  it("the TS limits equal the migration's", () => {
    expect(SQL).toContain(`total >= ${NPS_MIN_RESPONSES}`);
    expect(SQL).toContain(`interval_months between 1 and ${NPS_INTERVAL_MAX}`);
    expect(SQL).toMatch(new RegExp(`interval_months\\s+integer not null default ${NPS_INTERVAL_DEFAULT} `));
  });

  it("form values", () => {
    expect(npsSettingsSchema.safeParse({ enabled: "on", interval_months: "6" }).data).toEqual({ enabled: true, interval_months: 6 });
    expect(npsSettingsSchema.safeParse({ enabled: null, interval_months: "25" }).success).toBe(false);
    expect(npsScoreSchema.safeParse({ score: "11" }).success).toBe(false);
    expect(npsScoreSchema.safeParse({ score: "0" }).data).toEqual({ score: 0 });
  });

  it("reads the database's answers defensively", () => {
    expect(parseNpsSummary({ allowed: true, score: 9, responded_on: "2026-12-01", count: 2, due: false })).toEqual({
      allowed: true,
      score: 9,
      respondedOn: "2026-12-01",
      count: 2,
      due: false,
      comment: null,
      fromSurvey: false,
    });
    // RET-03 follow-up (owner (976) ב): the latest answer's comment and whether it came from the survey page
    expect(parseNpsSummary({ allowed: true, score: 3, responded_on: "2026-12-27", count: 1, due: false, source: "survey", comment: "שירות איטי" })).toMatchObject({
      comment: "שירות איטי",
      fromSurvey: true,
    });
    expect(parseNpsSummary(null).allowed).toBe(false);
    const report = parseNpsReport({ allowed: true, total: 5, promoters: 2, passives: 1, detractors: 2, average: "6.8", nps: 0, by_month: [{ month: "2026-12", total: 5, nps: 0 }, null] });
    expect(report).toMatchObject({ total: 5, average: 6.8, nps: 0, byMonth: [{ month: "2026-12", total: 5, nps: 0 }] });
  });
});

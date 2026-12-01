import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { HEALTH_REASON_LABELS, HEALTH_SETUP_TOTAL, healthRule, parseOrgHealth, type HealthFacts } from "@/features/platform/health";

import fixture from "./fixtures/org-health.json";

// TRU-05: healthRule() mirrors app.org_health_rule (migration 021433); tests/db/440 runs the same fixture in SQL.
describe("TRU-05 health score", () => {
  it("matches the shared fixture", () => {
    for (const c of fixture) expect(healthRule(c.facts as HealthFacts), c.name).toEqual(c.expect);
  });

  it("every reason has a Hebrew line", () => {
    for (const c of fixture) for (const r of c.expect.reasons) expect(HEALTH_REASON_LABELS[r as keyof typeof HEALTH_REASON_LABELS]).toBeTruthy();
  });

  it("the database judges as many setup items as the USR-04 checklist has", () => {
    const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261006021433_org_health_score.sql"), "utf8");
    expect(sql).toContain(`'setup_total', ${HEALTH_SETUP_TOTAL},`);
    expect(sql).toContain(`v_setup, ${HEALTH_SETUP_TOTAL},`);
  });

  it("parses an answer and refuses anything else", () => {
    expect(parseOrgHealth(null)).toBeNull();
    expect(parseOrgHealth({ score: 10, band: "bad" })).toBeNull();
    const h = parseOrgHealth({ score: 10, band: "weak", weakening: true, reasons: ["no_active_users", "x"], members: 2 });
    expect(h?.reasons).toEqual(["no_active_users"]);
    expect(h?.members).toBe(2);
    expect(h?.sign_ins).toBe(0);
  });
});

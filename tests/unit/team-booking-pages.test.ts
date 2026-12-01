import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { TEAM_PAGE_MAX_REPS, teamPageReps } from "@/features/booking/schema";

// CAL-15: the settings screen's copy of app.booking_page_reps (the database decides; this only draws the screen)
describe("team booking page reps (CAL-15)", () => {
  const roles = new Map([
    ["a-owner", "owner"],
    ["b-admin", "admin"],
    ["c-manager", "manager"],
    ["d-member", "member"],
    ["e-viewer", "viewer"],
    ["f-member", "member"],
  ]);
  const team = ["b-admin", "c-manager", "d-member", "e-viewer", "f-member", "g-gone"];

  it("an owner's or admin's page holds every active non-viewer member", () => {
    expect(teamPageReps(team, "a-owner", roles)).toEqual(["b-admin", "c-manager", "d-member", "f-member"]);
    expect(teamPageReps(team, "b-admin", roles)).toEqual(["b-admin", "c-manager", "d-member", "f-member"]);
  });

  it("a manager's page holds the member-role people and the manager; a page whose maker left, the member-role people", () => {
    expect(teamPageReps(team, "c-manager", roles)).toEqual(["c-manager", "d-member", "f-member"]);
    expect(teamPageReps(["d-member"], "c-manager", roles)).toEqual(["c-manager", "d-member"]);
    expect(teamPageReps(team, "z-left", roles)).toEqual(["d-member", "f-member"]);
    expect(teamPageReps(team, null, roles)).toEqual(["d-member", "f-member"]);
  });

  it("at most 25, the first by user id, as the migration", () => {
    const many = Array.from({ length: 30 }, (_, i) => `m${String(i).padStart(2, "0")}`);
    const all = new Map(many.map((id) => [id, "member"]));
    expect(teamPageReps(many, null, all)).toEqual(many.slice(0, TEAM_PAGE_MAX_REPS));
    const dir = path.join(process.cwd(), "supabase/migrations");
    const sql = readFileSync(path.join(dir, readdirSync(dir).find((f) => f.endsWith("_team_booking_pages.sql")) as string), "utf8");
    const body = sql.slice(sql.indexOf("create or replace function app.booking_team_reps("));
    expect(body.slice(0, body.indexOf("$$;"))).toMatch(new RegExp(`order by r\\.user_id\\s+limit ${TEAM_PAGE_MAX_REPS}\\s`));
  });
});

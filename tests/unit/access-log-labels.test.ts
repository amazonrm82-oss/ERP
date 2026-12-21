import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { accessActionLabel, accessCountText, accessSubjectLabel, parseAccessItem } from "@/features/access-log/labels";

// PRK-03: the access log's entries in Hebrew, and its answer parsed strictly.
describe("personal data access log labels (PRK-03)", () => {
  const migration = readFileSync("supabase/migrations/20261006021414_personal_data_access_log.sql", "utf8");

  it("names every action the database answers", () => {
    const listed = migration.match(/action in \(([^)]*)\)/)![1].match(/'([a-z_]+)'/g)!.map((code) => code.slice(1, -1));
    for (const action of [...listed, "card", "file", "over_cap", "api", "email_forward"]) {
      expect(accessActionLabel({ action }), action).not.toBe(action);
    }
  });

  it("counts views, exported rows and erased records", () => {
    expect(accessCountText({ kind: "view", views: 1, rows: null })).toBeNull();
    expect(accessCountText({ kind: "view", views: 3, rows: null })).toBe("3 פעמים");
    expect(accessCountText({ kind: "export", views: null, rows: 12 })).toBe("12 שורות");
    expect(accessCountText({ kind: "delete", views: null, rows: 4 })).toBe("4 רשומות");
  });

  it("names the subjects that are not records, never the four record types", () => {
    expect(accessSubjectLabel("full_export")).toBe("כל נתוני העסק");
    expect(accessSubjectLabel("lead")).toBeNull();
    expect(accessSubjectLabel(null)).toBeNull();
  });

  it("parses an item and refuses an unknown shape", () => {
    expect(parseAccessItem({ kind: "view", action: "card", at: "2026-11-30T10:00:00Z", user_id: "u", entity_type: "lead", entity_id: "e", views: 2, support: false, rows: null })).toEqual({
      kind: "view",
      action: "card",
      at: "2026-11-30T10:00:00Z",
      lastAt: "2026-11-30T10:00:00Z",
      userId: "u",
      entityType: "lead",
      entityId: "e",
      views: 2,
      support: false,
      rows: null,
    });
    expect(parseAccessItem({ kind: "edit", action: "x", at: "t" })).toBeNull();
    expect(parseAccessItem(null)).toBeNull();
    expect(parseAccessItem([])).toBeNull();
  });
});

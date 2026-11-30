import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { notificationHref } from "@/features/notifications/links";
import { EXPORT_DAYS, INACTIVE_DAYS, membersWithoutSecondStep, parseInactiveMembers } from "@/features/privacy-report/report";

// PRK-05: the report page and the monthly notice count the same things over the same periods.
describe("privacy report (PRK-05)", () => {
  const migration = readFileSync("supabase/migrations/20261006021415_privacy_report.sql", "utf8");

  it("uses the notice's periods", () => {
    expect(migration).toContain(`now() - interval '${INACTIVE_DAYS} days'`);
    expect(migration).toContain(`'לא נכנסו ${INACTIVE_DAYS} יום: '`);
    expect(migration).toContain(`now() - interval '${EXPORT_DAYS} days'`);
    expect(migration).toContain(`'ייצואים ב-${EXPORT_DAYS} יום: '`);
  });

  it("parses the inactive members strictly", () => {
    expect(parseInactiveMembers([{ user_id: "a", last_sign_in_at: null }, { user_id: "b", last_sign_in_at: "2026-01-01T00:00:00Z" }, { x: 1 }, null])).toEqual([
      { userId: "a", lastSignInAt: null },
      { userId: "b", lastSignInAt: "2026-01-01T00:00:00Z" },
    ]);
    expect(parseInactiveMembers({})).toEqual([]);
  });

  it("lists the active members without a second step", () => {
    const members = [
      { userId: "a", status: "active" },
      { userId: "b", status: "active" },
      { userId: "c", status: "suspended" },
    ];
    expect(membersWithoutSecondStep(members, ["a"]).map((m) => m.userId)).toEqual(["b"]);
  });

  it("the notice opens the report", () => {
    expect(notificationHref("org", "privacy_report", "org")).toBe("/o/org/settings/privacy/report");
  });
});

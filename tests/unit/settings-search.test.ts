import { describe, expect, it } from "vitest";

import { filterSettingsGroups, settingsMatchCountText, settingsNoMatchText, settingsSectionMatches } from "@/features/settings/search";
import { settingsAccessFor, settingsGroups } from "@/features/settings/sections";

// 1045 (owner): the search box over the settings sections uses the command palette's matching
const groups = settingsGroups("org-1", settingsAccessFor({ role: "owner", canWrite: true, canDelete: true, priceLists: true, punchCards: true, invoicing: true, granted: [] }));
const labels = (q: string) => filterSettingsGroups(groups, q).flatMap((g) => g.sections.map((s) => s.label));

describe("settings search (1045)", () => {
  it("keeps every group while nothing is typed", () => {
    expect(filterSettingsGroups(groups, "")).toBe(groups);
    expect(filterSettingsGroups(groups, "   ")).toBe(groups);
  });

  it("finds a section by its label, with one attached letter and final letters folded", () => {
    expect(labels("תגיות")).toContain("תגיות");
    expect(labels("לתגיות")).toContain("תגיות");
    expect(labels("מחירונ")).toContain("מחירונים");
  });

  it("finds every section of a group by the group's name, and keeps the list's order", () => {
    const connections = groups.find((g) => g.label === "חיבורים")!;
    const found = filterSettingsGroups(groups, "חיבורים").find((g) => g.label === "חיבורים")!;
    expect(found.sections.map((s) => s.href)).toEqual(connections.sections.map((s) => s.href));
  });

  it("drops groups left empty, and answers nothing for words no section holds", () => {
    expect(filterSettingsGroups(groups, "zzzz")).toEqual([]);
    expect(filterSettingsGroups(groups, "webhooks").every((g) => g.sections.length > 0)).toBe(true);
    expect(settingsSectionMatches({ href: "/x", label: "תגיות", description: "סימון רשומות" }, "התאמה אישית", "סימון")).toBe(true);
  });

  it("says what it found in Hebrew", () => {
    expect(settingsNoMatchText(" אבג ")).toBe('אין הגדרה שמתאימה ל"אבג"');
    expect(settingsMatchCountText(1)).toBe("נמצאה הגדרה אחת");
    expect(settingsMatchCountText(4)).toBe("נמצאו 4 הגדרות");
  });
});

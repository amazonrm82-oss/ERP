import { describe, expect, it } from "vitest";

import { projectStatusMessage, publicProjectStatusFrom, statusPercent } from "@/features/project-status/public";

const answer = {
  business: { name: "סטודיו" },
  brand: { logo: null, color: "#123456" },
  project: {
    name: "שיפוץ",
    stage: "בביצוע",
    stage_done: false,
    tasks_total: 4,
    tasks_done: 1,
    start_date: "2026-12-01",
    due_date: null,
    completed_on: null,
    note: "מתקדמים",
    note_on: "2026-12-20",
  },
  built_with: true,
};

describe("PRJ-07: a project's status for the customer", () => {
  it("reads the database's answer and refuses any other shape", () => {
    expect(publicProjectStatusFrom(answer)).toMatchObject({ businessName: "סטודיו", name: "שיפוץ", stage: "בביצוע", tasksTotal: 4, tasksDone: 1, note: "מתקדמים" });
    expect(publicProjectStatusFrom({ ...answer, project: { ...answer.project, start_date: "1.12.2026" } })).toBeNull();
    expect(publicProjectStatusFrom({ rate_limited: true })).toBeNull();
  });

  it("works out the progress", () => {
    expect(statusPercent({ tasksTotal: 4, tasksDone: 1 })).toBe(25);
    expect(statusPercent({ tasksTotal: 0, tasksDone: 0 })).toBeNull();
  });

  it("writes the message with the link", () => {
    expect(projectStatusMessage("https://x/f/project/t", "סטודיו", "שיפוץ")).toBe('שלום, כאן סטודיו. מצב הפרויקט "שיפוץ" מתעדכן כאן: https://x/f/project/t');
    expect(projectStatusMessage("u", null, "פ")).toBe('שלום, מצב הפרויקט "פ" מתעדכן כאן: u');
  });
});

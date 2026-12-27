import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  boardColumns,
  boardOf,
  boardStages,
  boardsOf,
  projectFileViewOrder,
  projectsOnBoard,
  elapsedClock,
  elapsedMinutes,
  formatMinutes,
  isProjectOverdue,
  parseDuration,
  parseTemplateTasksText,
  progressPercent,
  projectEventText,
  readTemplateTasks,
  templateTasksText,
  type ProjectStage,
} from "@/features/projects/model";

describe("projects (PRJ-01..PRJ-04): the pure rules", () => {
  it("progress is done over all, rounded down, none without tasks", () => {
    expect(progressPercent(0, 0)).toBeNull();
    expect(progressPercent(3, 1)).toBe(33);
    expect(progressPercent(3, 2)).toBe(66);
    expect(progressPercent(3, 3)).toBe(100);
    expect(progressPercent(199, 198)).toBe(99);
  });

  it("a project is overdue only with a past due date and while not completed", () => {
    expect(isProjectOverdue({ dueDate: "2026-12-01", completedAt: null }, "2026-12-02")).toBe(true);
    expect(isProjectOverdue({ dueDate: "2026-12-02", completedAt: null }, "2026-12-02")).toBe(false);
    expect(isProjectOverdue({ dueDate: "2026-12-01", completedAt: "2026-12-05T10:00:00Z" }, "2026-12-09")).toBe(false);
    expect(isProjectOverdue({ dueDate: null, completedAt: null }, "2026-12-09")).toBe(false);
  });

  it("reads and writes the template's task lines", () => {
    const parsed = parseTemplateTasksText("0 | שיחת פתיחה | שיחה\n\n3 | הזמנת חומרים\n14 | מסירה | פגישה");
    expect(parsed).toEqual({
      ok: true,
      tasks: [
        { title: "שיחת פתיחה", days: 0, owner: "project", type: "call" },
        { title: "הזמנת חומרים", days: 3, owner: "project", type: "todo" },
        { title: "מסירה", days: 14, owner: "project", type: "meeting" },
      ],
    });
    if (parsed.ok) expect(parseTemplateTasksText(templateTasksText(parsed.tasks))).toEqual(parsed);
    expect(parseTemplateTasksText("366 | רחוק").ok).toBe(false);
    expect(parseTemplateTasksText("שלוש | בלי מספר").ok).toBe(false);
    expect(parseTemplateTasksText("1 | x | טלפון").ok).toBe(false);
    expect(parseTemplateTasksText(Array.from({ length: 51 }, (_, i) => `${i} | ${i}`).join("\n")).ok).toBe(false);
  });

  it("a stored task list keeps only the database's shape", () => {
    expect(
      readTemplateTasks([
        { title: "ok", days: 1, owner: "deal", type: "todo" },
        { title: "bad days", days: 1.5, owner: "project", type: "todo" },
        { title: "bad owner", days: 1, owner: "someone", type: "todo" },
        "not an object",
      ]),
    ).toEqual([{ title: "ok", days: 1, owner: "deal", type: "todo" }]);
    expect(readTemplateTasks(null)).toEqual([]);
  });

  it("the task list's shape is the database's (app.project_template_tasks_ok)", () => {
    const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261006021679_projects.sql"), "utf8");
    expect(sql).toContain("(v_item ->> 'type') not in ('todo', 'call', 'meeting')");
    expect(sql).toContain("jsonb_array_length(p_tasks) > 50");
    expect(sql).toContain("(v_item ->> 'days')::integer > 365");
  });

  it("durations and the stopwatch", () => {
    expect(parseDuration("1:30")).toBe(90);
    expect(parseDuration("0:45")).toBe(45);
    expect(parseDuration("1.5")).toBe(90);
    expect(parseDuration("2")).toBe(120);
    expect(parseDuration("90")).toBe(90);
    expect(parseDuration("1:75")).toBeNull();
    expect(parseDuration("25:00")).toBeNull();
    expect(parseDuration("0")).toBeNull();
    expect(parseDuration("abc")).toBeNull();
    expect(formatMinutes(45)).toBe("45 דק׳");
    expect(formatMinutes(125)).toBe("2:05 שע׳");
    const now = new Date("2026-12-26T10:00:30Z");
    expect(elapsedMinutes("2026-12-26T09:00:00Z", now)).toBe(61);
    expect(elapsedMinutes("2026-12-26T10:00:20Z", now)).toBe(1);
    expect(elapsedClock("2026-12-26T08:59:00Z", now)).toBe("1:01:30");
  });

  it("the board groups projects by stage in order; a project of an unknown stage lands in the first column", () => {
    const stages: ProjectStage[] = [
      { id: "b", name: "בביצוע", position: 1, kind: "open", color: null, templateId: null },
      { id: "a", name: "לפני", position: 0, kind: "open", color: null, templateId: null },
    ];
    const columns = boardColumns(stages, [
      { id: "1", stageId: "b" },
      { id: "2", stageId: "gone" },
      { id: "3", stageId: "a" },
    ]);
    expect(columns.map((c) => [c.stage.id, c.projects.map((p) => p.id)])).toEqual([
      ["a", ["2", "3"]],
      ["b", ["1"]],
    ]);
  });

  it("owner (933) ב: a template's board is its own stages once it has any, else the business-wide board", () => {
    const stages: ProjectStage[] = [
      { id: "g2", name: "הושלם", position: 1, kind: "done", color: null, templateId: null },
      { id: "g1", name: "לפני", position: 0, kind: "open", color: null, templateId: null },
      { id: "r1", name: "הריסה", position: 0, kind: "open", color: null, templateId: "renovation" },
    ];
    expect(boardOf(stages, null)).toBeNull();
    expect(boardOf(stages, "renovation")).toBe("renovation");
    expect(boardOf(stages, "plain")).toBeNull();
    expect(boardStages(stages, null).map((s) => s.id)).toEqual(["g1", "g2"]);
    expect(boardStages(stages, "plain").map((s) => s.id)).toEqual(["g1", "g2"]);
    expect(boardStages(stages, "renovation").map((s) => s.id)).toEqual(["r1"]);
    expect(boardsOf(stages, [{ id: "plain", name: "בסיסי" }, { id: "renovation", name: "שיפוץ" }])).toEqual([
      { key: null, name: "כללי" },
      { key: "renovation", name: "שיפוץ" },
    ]);
    const projects = [
      { id: "1", templateId: null },
      { id: "2", templateId: "plain" },
      { id: "3", templateId: "renovation" },
    ];
    expect(projectsOnBoard(stages, projects, null).map((p) => p.id)).toEqual(["1", "2"]);
    expect(projectsOnBoard(stages, projects, "renovation").map((p) => p.id)).toEqual(["3"]);
  });

  it("owner (975) ב: a project file's view is noted on its contact, else company, else deal", () => {
    expect(projectFileViewOrder({ contactId: "c", companyId: "co", dealId: "d" })).toEqual([["contact", "c"], ["company", "co"], ["deal", "d"]]);
    expect(projectFileViewOrder({ contactId: null, companyId: null, dealId: "d" })).toEqual([["deal", "d"]]);
    expect(projectFileViewOrder({ contactId: null, companyId: null, dealId: null })).toEqual([]);
  });

  it("the timeline lines name what happened", () => {
    expect(projectEventText("stage", { from: "לפני התחלה", to: "בביצוע" }, () => null)).toBe('השלב הוחלף מ"לפני התחלה" ל"בביצוע"');
    expect(projectEventText("task_done", { task_id: "x" }, () => null, "שיחה")).toBe("משימה בוצעה: שיחה");
    // a stored title is never shown (review L4): only the title the reader can read now
    expect(projectEventText("task_done", { title: "סוד" }, () => null)).toBe("משימה בוצעה");
    expect(projectEventText("owner", { owner_id: "u1" }, () => "דנה")).toBe("האחראי הוחלף לדנה");
    expect(projectEventText("unknown", {}, () => null)).toBe("עדכון בפרויקט");
  });
});

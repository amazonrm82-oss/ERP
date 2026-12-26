import { describe, expect, it } from "vitest";

import { checklistDefinition, checklistProgress, missingItems, movesForward, splitChecklist, type ChecklistItem, type StageRef } from "@/features/stage-checklists/move";
import { requiredAnswer } from "@/features/custom-fields/required-move";

const stage = (id: string, position: number, kind = "open", pipelineId = "p1"): StageRef => ({ id, pipelineId, position, kind });

describe("stage checklists (PLB-01)", () => {
  it("asks only on a forward move: a later open stage of the same pipeline, or a won stage", () => {
    expect(movesForward(stage("a", 0), stage("b", 1))).toBe(true);
    expect(movesForward(stage("a", 0), stage("w", 9, "won"))).toBe(true);
    expect(movesForward(stage("b", 1), stage("a", 0))).toBe(false);
    expect(movesForward(stage("a", 0), stage("l", 9, "lost"))).toBe(false);
    expect(movesForward(stage("a", 0), stage("a", 0))).toBe(false);
    expect(movesForward(stage("a", 0), stage("x", 5, "open", "p2"))).toBe(false);
    expect(movesForward(stage("w", 9, "won"), stage("x", 10))).toBe(false);
    expect(movesForward(undefined, stage("b", 1))).toBe(false);
  });

  it("lists the stage's required items not ticked, in order", () => {
    const items: ChecklistItem[] = [
      { id: "2", stageId: "a", label: "שני", isRequired: true, position: 1 },
      { id: "1", stageId: "a", label: "ראשון", isRequired: true, position: 0 },
      { id: "3", stageId: "a", label: "רשות", isRequired: false, position: 2 },
      { id: "4", stageId: "b", label: "שלב אחר", isRequired: true, position: 0 },
    ];
    expect(missingItems(items, "a", new Set()).map((i) => i.id)).toEqual(["1", "2"]);
    expect(missingItems(items, "a", new Set(["1"])).map((i) => i.id)).toEqual(["2"]);
    expect(checklistProgress(items.filter((i) => i.stageId === "a"), new Set(["1", "3"]))?.text).toBe("2 מתוך 3");
    expect(checklistProgress([], new Set())).toBeNull();
  });

  it("asks the items as required checkboxes and hands the ticked ones apart from the fields", () => {
    const field = checklistDefinition({ id: "i1", label: "נשלחה הצעה" });
    const form = new FormData();
    form.set("required_fields_asked", "1");
    const refused = requiredAnswer([field], form);
    expect(refused.ok).toBe(false);
    form.set("cf_checklist:i1", "on");
    const answer = requiredAnswer([field], form);
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(splitChecklist({ ...answer.patch, amount: 5 })).toEqual({ checks: ["i1"], rest: { amount: 5 } });
    expect(splitChecklist({ "checklist:i2": false })).toEqual({ checks: [], rest: undefined });
  });
});

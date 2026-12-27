// PLB-01: a checklist per pipeline stage. A move by hand that takes a deal forward out of its stage asks for the stage's
// required items that are not ticked, as checkboxes in the window that asks for required fields; the ticks are saved before
// the move. Since owner (919) ב the database refuses such a person's move too (trigger deals_zzzz_stage_checklist, migration
// stage_checklist_required, the same forward rule as movesForward below). Pure: shared by the server check and the unit tests.

import type { Json } from "@/lib/database.types";

import type { FieldDefinition } from "@/features/custom-fields/types";

export const CHECKLIST_PREFIX = "checklist:";
export const CHECKLIST_ITEM_MAX = 20;
export const CHECKLIST_LABEL_MAX = 200;

export type StageRef = { id: string; pipelineId: string; position: number; kind: string };
export type ChecklistItem = { id: string; stageId: string; label: string; isRequired: boolean; position: number };

/** Whether a move from one stage to another takes the deal forward out of the first: a later open stage of the same pipeline, or a won stage. */
export function movesForward(current: StageRef | undefined, target: StageRef | undefined): boolean {
  if (!current || !target || current.id === target.id || current.kind !== "open") return false;
  if (current.pipelineId !== target.pipelineId) return false;
  if (target.kind === "won") return true;
  return target.kind === "open" && target.position > current.position;
}

/** The required items of a stage that a deal has not ticked, in the list's order. */
export function missingItems(items: ChecklistItem[], stageId: string, ticked: ReadonlySet<string>): ChecklistItem[] {
  return items
    .filter((item) => item.stageId === stageId && item.isRequired && !ticked.has(item.id))
    .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
}

/** An item as the move asks for it: a required checkbox the custom-field inputs know how to show and parse. */
export function checklistDefinition(item: Pick<ChecklistItem, "id" | "label">): FieldDefinition {
  const key = `${CHECKLIST_PREFIX}${item.id}`;
  return { id: key, key, label: item.label, type: "checkbox", options: [], isRequired: true, isActive: true, helpText: "רשימת התיוג של השלב" };
}

export function isChecklistKey(key: string): boolean {
  return key.startsWith(CHECKLIST_PREFIX) && key.length > CHECKLIST_PREFIX.length;
}

/** The ticked items a move collected (true values of checklist keys), and the rest of the patch. */
export function splitChecklist(patch: Record<string, Json> | undefined): { checks: string[]; rest: Record<string, Json> | undefined } {
  if (!patch) return { checks: [], rest: undefined };
  const checks: string[] = [];
  const rest: Record<string, Json> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (isChecklistKey(key)) {
      if (value === true) checks.push(key.slice(CHECKLIST_PREFIX.length));
    } else rest[key] = value;
  }
  return { checks, rest: Object.keys(rest).length ? rest : undefined };
}

/** "2 מתוך 3" for the deal card. */
export function checklistProgress(items: ChecklistItem[], ticked: ReadonlySet<string>): { done: number; total: number; text: string } | null {
  if (items.length === 0) return null;
  const done = items.filter((item) => ticked.has(item.id)).length;
  return { done, total: items.length, text: `${done} מתוך ${items.length}` };
}

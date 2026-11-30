// AUT-10 (owner, 30 November 2026, answers (576) ב, (577) ב, (578) ב): waits and branches in an automation's steps.
// The steps stay one flat list with marker steps that open and close a block (so every check that walks a rule's steps
// sees the steps inside a branch too):
//   {type: wait, amount, unit}                         wait that long (1 minute .. 365 days)
//   {type: wait, amount, unit, conditions} [wait_else …] wait_end
//                                                      wait until the conditions hold, at most that long; holding goes on
//                                                      after wait_end, the end of the wait runs the "otherwise" steps
//                                                      (between wait_else and wait_end) and then the run ends
//   branch_if {conditions} … (branch_elif {conditions} …){0..4} (branch_else …)? branch_end
//                                                      the first section whose conditions hold, else "otherwise"
// flowProblem() is app.automation_flow_parse()'s judgement (shared fixture tests/unit/fixtures/automation-flows.json, read
// by the unit test and by database test 436): keep the two in step.

export const FLOW_MARKERS = ["wait_else", "wait_end", "branch_if", "branch_elif", "branch_else", "branch_end"] as const;
export const WAIT_UNITS = ["minutes", "hours", "days"] as const;
export type WaitUnit = (typeof WAIT_UNITS)[number];
export const WAIT_UNIT_LABELS: Record<WaitUnit, string> = { minutes: "דקות", hours: "שעות", days: "ימים" };
/** 365 days in each unit (owner (576) ב). */
export const WAIT_MAX: Record<WaitUnit, number> = { minutes: 525_600, hours: 8_760, days: 365 };
export const MAX_FLOW_STEPS = 60;
export const MAX_WORK_STEPS = 20;
export const MAX_WAITS = 10;
export const MAX_BRANCH_SECTIONS = 5;
export const MAX_FLOW_DEPTH = 2;
/** Without a wait or a branch a rule keeps the old limit of 10 steps. */
export const MAX_PLAIN_STEPS = 10;
/** A button's rule never waits: after a wait the run has no session, so the presser's checks could not hold. */
export const MANUAL_WAIT_TEXT = "אוטומציה של כפתור לא יכולה להמתין: אחרי המתנה ההמשך רץ בלי מי שלחץ. אפשר להשתמש בפיצול בלי המתנה.";

export type FlowProblem = "shape" | "too_many" | "depth" | "conditions" | "wait" | "wait_shape" | "branches";

export const FLOW_PROBLEM_TEXT: Record<FlowProblem, string> = {
  shape: "המבנה של הפיצולים לא שלם: לכל \"אם\" צריך \"סוף הפיצול\", ו\"אחרת אם\" ו\"אחרת\" באים רק בתוך פיצול, לפני \"אחרת\" האחרון.",
  too_many: `עד ${MAX_WORK_STEPS} פעולות, ${MAX_WAITS} המתנות ו-${MAX_FLOW_STEPS} צעדים בסך הכול.`,
  depth: "אפשר פיצול או המתנה עם תנאי בתוך פיצול אחד, לא בתוך שניים.",
  conditions: "לכל \"אם\", \"אחרת אם\" והמתנה עד שתנאי מתקיים צריך לפחות תנאי אחד תקין.",
  wait: "משך ההמתנה הוא מספר שלם, מדקה אחת ועד 365 ימים.",
  wait_shape: "אחרי \"המתנה עד שתנאי מתקיים\" באים \"אם לא התקיים עד הסוף\" או \"סוף ההמתנה\", ולכל המתנה כזו צריך \"סוף ההמתנה\".",
  branches: `בפיצול יש עד ${MAX_BRANCH_SECTIONS} ענפים עם תנאי, ועוד "אחרת" אחד.`,
};

type Step = Record<string, unknown>;

const isStep = (value: unknown): value is Step => !!value && typeof value === "object" && !Array.isArray(value);

/** The conditions of a branch or an until-wait: a non-empty list (its items are judged by the database's own rule). */
function conditionsOk(value: unknown): boolean {
  return Array.isArray(value) && value.length >= 1 && value.length <= 10 && value.every(isStep);
}

/** A wait step's length is valid: a whole number from 1 to 365 days in its unit. */
export function waitOk(step: Step): boolean {
  const unit = step.unit;
  const amount = step.amount;
  return (
    typeof amount === "number" &&
    Number.isInteger(amount) &&
    amount >= 1 &&
    typeof unit === "string" &&
    (WAIT_UNITS as readonly string[]).includes(unit) &&
    amount <= WAIT_MAX[unit as WaitUnit]
  );
}

/** Whether a list of stored steps holds a wait or a branch. */
export function hasFlowBlocks(actions: ReadonlyArray<Step>): boolean {
  return actions.some((a) => a.type === "wait" || (FLOW_MARKERS as readonly unknown[]).includes(a.type));
}

/** null when the stored steps have a shape the engine runs, else the problem (= app.automation_flow_parse). */
export function flowProblem(actions: unknown): FlowProblem | null {
  if (!Array.isArray(actions)) return "shape";
  if (actions.length > MAX_FLOW_STEPS) return "too_many";
  type Open = { kind: "branch" | "wait"; sections: number; hasElse: boolean };
  const stack: Open[] = [];
  let work = 0;
  let waits = 0;
  for (let i = 0; i < actions.length; i += 1) {
    const step = actions[i];
    if (!isStep(step)) return "shape";
    const top = stack.at(-1);
    switch (step.type) {
      case "branch_if":
        if (!conditionsOk(step.conditions)) return "conditions";
        if (stack.length >= MAX_FLOW_DEPTH) return "depth";
        stack.push({ kind: "branch", sections: 1, hasElse: false });
        break;
      case "branch_elif":
        if (!top || top.kind !== "branch" || top.hasElse) return "shape";
        if (top.sections >= MAX_BRANCH_SECTIONS) return "branches";
        if (!conditionsOk(step.conditions)) return "conditions";
        top.sections += 1;
        break;
      case "branch_else":
        if (!top || top.kind !== "branch" || top.hasElse) return "shape";
        top.hasElse = true;
        break;
      case "branch_end":
        if (!top || top.kind !== "branch") return "shape";
        stack.pop();
        break;
      case "wait": {
        if (!waitOk(step)) return "wait";
        waits += 1;
        if ("conditions" in step) {
          if (!conditionsOk(step.conditions)) return "conditions";
          if (stack.length >= MAX_FLOW_DEPTH) return "depth";
          const next = actions[i + 1];
          if (!isStep(next) || (next.type !== "wait_else" && next.type !== "wait_end")) return "wait_shape";
          stack.push({ kind: "wait", sections: 1, hasElse: false });
        }
        break;
      }
      case "wait_else":
        if (!top || top.kind !== "wait" || top.hasElse) return "wait_shape";
        top.hasElse = true;
        break;
      case "wait_end":
        if (!top || top.kind !== "wait") return "wait_shape";
        stack.pop();
        break;
      default:
        work += 1;
    }
  }
  if (stack.length > 0) return "shape";
  if (work > MAX_WORK_STEPS || waits > MAX_WAITS) return "too_many";
  return null;
}

/** How deep each step sits in blocks, for the builder's indentation (a marker that closes or splits a block sits at its block's level). */
export function flowDepths(types: ReadonlyArray<string>): number[] {
  let depth = 0;
  return types.map((type) => {
    if (type === "branch_end" || type === "wait_end") {
      depth = Math.max(0, depth - 1);
      return depth;
    }
    if (type === "branch_elif" || type === "branch_else" || type === "wait_else") return Math.max(0, depth - 1);
    if (type === "branch_if" || type === "wait_until") {
      depth += 1;
      return depth - 1;
    }
    return depth;
  });
}

/** The builder's step types of waits and branches (an until-wait is "wait_until" in the builder, a wait with conditions when saved). */
export const BUILDER_FLOW_TYPES = ["wait", "wait_until", "wait_else", "wait_end", "branch_if", "branch_elif", "branch_else", "branch_end"] as const;
export type BuilderFlowType = (typeof BUILDER_FLOW_TYPES)[number];

export const FLOW_STEP_LABELS: Record<BuilderFlowType, string> = {
  wait: "המתנה",
  wait_until: "המתנה עד שתנאי מתקיים",
  wait_else: "אם התנאי לא התקיים עד הסוף",
  wait_end: "סוף ההמתנה",
  branch_if: "פיצול: אם",
  branch_elif: "אחרת אם",
  branch_else: "אחרת",
  branch_end: "סוף הפיצול",
};

export function isBuilderFlowType(type: unknown): type is BuilderFlowType {
  return typeof type === "string" && (BUILDER_FLOW_TYPES as readonly string[]).includes(type);
}

/** The run log's labels of the engine's flow entries. */
export const FLOW_LOG_LABELS: Record<string, string> = { wait: "המתנה", branch: "פיצול", flow: "המתנות ופיצולים" };

/** The run log's text of a flow entry that worked ("נבחר ענף 2", "המתנה עד …", "התנאי התקיים"), or null for any other entry. */
export function flowLogText(
  step: { action: string | null; branch?: number | string; until?: string; held?: boolean },
  when: (iso: string) => string,
): string | null {
  if (step.action === "branch") {
    if (step.branch === "else") return "נבחר הענף \"אחרת\"";
    if (step.branch === "none") return "אף ענף לא התאים";
    return typeof step.branch === "number" ? `נבחר ענף ${step.branch}` : null;
  }
  if (step.action === "wait") {
    if (step.held === true) return "התנאי התקיים";
    if (step.held === false) return "התנאי לא התקיים עד הסוף";
    return step.until ? `המתנה עד ${when(step.until)}` : null;
  }
  return null;
}

/** "3 ימים" / "יום אחד" / "שעה אחת" / "דקה אחת". */
export function waitText(amount: unknown, unit: unknown): string {
  const n = typeof amount === "number" ? amount : Number(amount);
  if (unit === "days") return n === 1 ? "יום אחד" : `${n} ימים`;
  if (unit === "hours") return n === 1 ? "שעה אחת" : `${n} שעות`;
  if (unit === "minutes") return n === 1 ? "דקה אחת" : `${n} דקות`;
  return "משך לא מוכר";
}

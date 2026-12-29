import type { FieldDefinition } from "@/features/custom-fields/types";
import { AI_STEP_FIELD_TYPES, AI_STEP_INSTRUCTIONS_MAX, AI_STEP_MODES, type AiStepMode } from "@/features/ai/automation-step";
import type { Json } from "@/lib/database.types";

import type { Entity } from "./definitions";

// AUT-14 (owner's answers (700) א, (701) ב, (707) א): a step that summarizes or classifies the rule's record through AI and
// saves the result as a note on it or in one of its fields, marked "נוצר ב-AI"; it never sends anything to a customer. The
// engine queues one job per run and step (app.automation_ai_step); the database checks the shape (app.automation_actions_ok)
// and, on a person's save, the record type, the field and the plan (trigger automations_ai_step_check).

export { AI_STEP_FIELD_TYPES, AI_STEP_INSTRUCTIONS_MAX, AI_STEP_MODES };

/** The record types an AI step fits (= the trigger's 'automation:ai_step'). */
export const AI_STEP_ENTITIES: readonly Entity[] = ["lead", "contact", "deal"];

export const AI_STEP_MODE_LABELS: Record<AiStepMode, string> = {
  summarize: "סיכום הרשומה",
  classify: "סיווג הרשומה",
};

/** = errors.ts "feature:ai_automation". */
export const AI_STEP_NOT_IN_PLAN =
  "צעדי AI באוטומציות אינם כלולים בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\", ושם גם איך מגדילים את החבילה.";

/** A tag's name limit (the tags' check, after trim); a classification's option becomes a tag (= app.ai_step_option_too_long). */
export const AI_STEP_TAG_NAME_MAX = 40;

/** AUT-14 (724) ג: a select/status field with an option a tag cannot be named by (over 40 characters after trim). */
export function aiStepOptionTooLong(field: Pick<FieldDefinition, "options">): boolean {
  return (field.options ?? []).some((option) => [...option.replace(/^ +| +$/g, "")].length > AI_STEP_TAG_NAME_MAX);
}

export const AI_STEP_OPTION_TOO_LONG = `לשדה הזה יש אפשרות ארוכה מ-${AI_STEP_TAG_NAME_MAX} תווים, ולכן אי אפשר לבחור אותו לסיווג: הסיווג נשמר גם כתגית, ושם של תגית הוא עד ${AI_STEP_TAG_NAME_MAX} תווים. אפשר לקצר את האפשרויות בהגדרות השדות.`;

/** AUT-14 (796) א: a field marked sensitive (PRK-01) is never filled by AI (= app.ai_step_target_sensitive). */
export const aiStepSensitiveField = (field: Pick<FieldDefinition, "privacyClass">): boolean => field.privacyClass === "sensitive";

/** = errors.ts "automation:ai_step_sensitive", with what to do. */
export const AI_STEP_SENSITIVE = "צעד AI לא ממלא שדה רגיש. יש לבחור שדה אחר.";
export const AI_STEP_SENSITIVE_STORED = "השדה סומן כרגיש, ולכן הצעד הזה לא ירוץ עד שיבחר בו שדה אחר.";

/** The label of a sensitive field the stored step still names. */
export const AI_STEP_SENSITIVE_MARK = "(שדה רגיש)";

/**
 * The fields a mode may write on a record type: active, of the mode's types, never unique or read-only; for a
 * classification also never a field with an option over 40 characters (724 ג); never a sensitive field (796 א); both unless
 * it is `keep`, the step's stored target (a stored step keeps its field, the database does not judge it again).
 */
export function aiStepTargetFields(
  entity: Entity,
  mode: AiStepMode,
  fields: Partial<Record<string, FieldDefinition[]>>,
  keep?: string,
): FieldDefinition[] {
  if (!AI_STEP_ENTITIES.includes(entity)) return [];
  return (fields[entity] ?? []).filter(
    (field) =>
      field.isActive &&
      AI_STEP_FIELD_TYPES[mode].includes(field.type) &&
      !field.isUnique &&
      !field.isReadOnly &&
      (mode !== "classify" || !aiStepOptionTooLong(field) || keep === `cf:${field.key}`) &&
      (!aiStepSensitiveField(field) || keep === `cf:${field.key}`),
  );
}

/** Whether the rule as stored holds exactly this step (= the trigger's "a step the rule already held"). */
function storedStepHeld(stored: readonly unknown[] | undefined, step: Record<string, Json>): boolean {
  const same = (a: unknown) => {
    if (!a || typeof a !== "object" || Array.isArray(a)) return false;
    const entries = Object.entries(a as Record<string, unknown>);
    return entries.length === Object.keys(step).length && entries.every(([key, value]) => step[key] === value);
  };
  return (stored ?? []).some(same);
}

/** The guidance as it may be stored (= the database's shape: \r\n folded, trimmed, no control character but \n), or null. */
export function cleanAiStepInstructions(raw: string | undefined): string | null | false {
  const value = (raw ?? "").replace(/\r\n?/g, "\n").replace(/^[ \n]+|[ \n]+$/g, "");
  if (value === "") return null;
  if ([...value].length > AI_STEP_INSTRUCTIONS_MAX) return false;
  if (/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(value)) return false;
  return value;
}

/** The builder's values -> the stored step, or a Hebrew message. */
export function aiStepAction(
  entity: Entity,
  input: { mode: AiStepMode; target: string; instructions?: string },
  // storedActions: the rule's steps as saved (an edit), so a stored classification keeps a field that gained a long option
  lookups: { aiAutomation?: boolean; fields: Partial<Record<string, FieldDefinition[]>>; storedActions?: readonly unknown[] },
): Record<string, Json> | string {
  if (!lookups.aiAutomation) return AI_STEP_NOT_IN_PLAN;
  if (!AI_STEP_ENTITIES.includes(entity)) return "צעד AI מתאים רק לאוטומציה של לידים, אנשי קשר או עסקאות.";
  if (input.mode === "classify" && input.target === "note") return "סיווג נשמר בשדה בחירה. יש לבחור שדה.";
  if (input.target !== "note") {
    const key = input.target.startsWith("cf:") ? input.target.slice(3) : "";
    // the option length is judged below (724 ג), with its own message
    if (!aiStepTargetFields(entity, input.mode, lookups.fields, input.target).some((field) => field.key === key)) {
      return input.mode === "classify"
        ? "יש לבחור שדה בחירה פעיל לסיווג."
        : "יש לבחור שדה טקסט פעיל לסיכום, או לשמור את הסיכום כהערה.";
    }
  }
  const instructions = cleanAiStepInstructions(input.instructions);
  if (instructions === false) return `ההנחיה לצעד ה-AI עד ${AI_STEP_INSTRUCTIONS_MAX} תווים, בלי תווים מיוחדים.`;
  const step: Record<string, Json> = { type: "ai_step", mode: input.mode, target: input.target, ...(instructions ? { instructions } : {}) };
  // AUT-14 (796) א: a new or changed AI step never fills a sensitive field (a stored one keeps it; its runs are refused)
  if (input.target !== "note") {
    const field = (lookups.fields[entity] ?? []).find((f) => `cf:${f.key}` === input.target);
    if (field && aiStepSensitiveField(field) && !storedStepHeld(lookups.storedActions, step)) return AI_STEP_SENSITIVE;
  }
  // AUT-14 (724) ג: a new or changed classification never names a field with an option over 40 characters
  if (input.mode === "classify") {
    const field = (lookups.fields[entity] ?? []).find((f) => `cf:${f.key}` === input.target);
    if (field && aiStepOptionTooLong(field) && !storedStepHeld(lookups.storedActions, step)) return AI_STEP_OPTION_TOO_LONG;
  }
  return step;
}

/** A stored step -> the builder's values. */
export function aiStepDraft(action: Record<string, unknown>): Record<string, string> {
  return {
    type: "ai_step",
    mode: action.mode === "classify" ? "classify" : "summarize",
    target: typeof action.target === "string" ? action.target : "note",
    instructions: typeof action.instructions === "string" ? action.instructions : "",
  };
}

/** AUT-14 (721) ג: a classification is also written as a tag on the record (= public.ai_step_record). */
export const AI_STEP_TAG_NOTE = "הסיווג נשמר גם כתגית";

/** AUT-14 (723) ג: a new classification removes the tag the step added for an earlier one of the same field. */
export const AI_STEP_TAG_REPLACE_NOTE = "תגית שהצעד הוסיף בסיווג קודם של אותו שדה מוסרת בסיווג חדש; תגית שמישהו הוסיף ידנית נשארת.";

/** `סיכום הרשומה, נשמר כהערה` for a rule's description. */
export function describeAiStep(action: Record<string, unknown>, entity: Entity, fields: Partial<Record<string, FieldDefinition[]>>): string {
  const mode: AiStepMode = action.mode === "classify" ? "classify" : "summarize";
  const target = typeof action.target === "string" ? action.target : "note";
  const where =
    target === "note"
      ? "נשמר כהערה"
      : `נשמר בשדה "${(fields[entity] ?? []).find((field) => `cf:${field.key}` === target)?.label ?? "שדה שנמחק"}"`;
  // AUT-14 (721) ג: a classification is also kept as a tag on the record
  return `${AI_STEP_MODE_LABELS[mode]}, ${where}, מסומן "נוצר ב-AI"${mode === "classify" ? `. ${AI_STEP_TAG_NOTE}` : ""}`;
}

/** The run log's line of a step's AI state (the step's `ai` and `ai_code`), or null when there is none. */
export function aiStepLogText(step: { ai?: string; aiCode?: string; aiOptions?: { shown: number; total: number } }): string | null {
  const text = aiStepStateText(step);
  // item 17: the composer left options out (their total length passed its budget); said beside whatever the state is
  if (text === null || !step.aiOptions) return text;
  return `${text} ${aiStepOptionsNote(step.aiOptions)}`;
}

/** Item 17: the run log's note when a classification was shown only part of its field's options. */
export function aiStepOptionsNote(options: { shown: number; total: number }): string {
  return `ל-AI נשלחו רק ${options.shown} מתוך ${options.total} האפשרויות של השדה, כי רשימת האפשרויות ארוכה מדי.`;
}

function aiStepStateText(step: { ai?: string; aiCode?: string }): string | null {
  switch (step.ai) {
    case "queued":
      return "נשלח לעיבוד AI. התוצאה תישמר ברשומה בדקות הקרובות.";
    case "done":
      // AUT-14 (721) ג: the field and the note were written; the tag was not added
      if (step.aiCode === "tag_too_long") return "בוצע: הסיווג נשמר ברשומה, מסומן \"נוצר ב-AI\". התגית לא נוספה: שם האפשרות ארוך מ-40 תווים.";
      if (step.aiCode === "tag_failed") return "בוצע: הסיווג נשמר ברשומה, מסומן \"נוצר ב-AI\". התגית לא נוספה.";
      return "בוצע: התוצאה נשמרה ברשומה, מסומנת \"נוצר ב-AI\".";
    case "failed":
      if (step.aiCode === "expired") return "לא נשמר: העיבוד לא הושלם בזמן, והקרדיט הוחזר.";
      // AUT-14 (719) ב: the waits job's backstop ended a step whose result never came
      if (step.aiCode === "timeout") return "לא נשמר: לא התקבלה תוצאה מה-AI תוך יממה, וההרצה המשיכה.";
      // RVW-198 (ב): the hourly sweep ended a step whose background job ended without recording it
      if (step.aiCode === "job_ended") return "לא נשמר: העבודה ברקע הסתיימה בלי תוצאה מה-AI.";
      // delta N5: nothing was sent and the credit went back
      if (step.aiCode === "input_too_large") return "לא נשלח: הרשומה וההגדרות של הצעד גדולות מדי לשליחה ל-AI, והקרדיט הוחזר.";
      return "לא נשמר: תקלה אצל ספק ה-AI.";
    case "refused":
      return `לא נשמר: ${AI_STEP_REFUSALS[step.aiCode ?? ""] ?? "התנאים לצעד כבר לא מתקיימים."}`;
    default:
      return null;
  }
}

const AI_STEP_REFUSALS: Record<string, string> = {
  rule_changed: "האוטומציה כובתה או נערכה מאז.",
  record_gone: "הרשומה נמחקה או בסל המחזור.",
  ai_off: "ה-AI כובה בעסק.",
  not_yet: "יכולות ה-AI עוד לא נפתחו.",
  read_only: "העסק לקריאה בלבד.",
  field_gone: "השדה נמחק, הוסתר או שונה.",
  cap: "קרדיטי ה-AI של האוטומציות לחודש נוצלו.",
  empty: "המודל לא החזיר טקסט.",
  not_an_option: "המודל לא בחר אחת מהאפשרויות של השדה.",
  field_value: "התשובה לא מתאימה לשדה.",
  write_failed: "השמירה ברשומה נכשלה.",
  stale_event: "עבר יותר מיום מאז שהאוטומציה רצה.",
  sensitive_mode: "מצב רגיש פעיל בעסק, ולכן לא נשלח מידע ל-AI.",
  // AUT-14 (796) א: the target field was marked sensitive after the rule was saved
  sensitive_field: "השדה סומן כרגיש, וצעד AI לא ממלא שדה רגיש. יש לבחור בצעד שדה אחר.",
  invalid: "הצעד לא תקין.",
};

// the flow markers of a list (waits and branches): no step of their own (= app.ai_step_marker)
const FLOW_MARKERS = new Set(["wait", "wait_else", "wait_end", "branch_if", "branch_elif", "branch_else", "branch_end"]);

/**
 * AUT-14 (owner (719) ב): whether a button rule holds a step after an AI step. A run with a session never waits, so such a
 * step never runs from the button (the builder says so, "רץ רק בהפעלה אוטומטית").
 */
export function aiStepButtonNote(manual: boolean, steps: ReadonlyArray<{ type?: string | null }>): boolean {
  if (!manual) return false;
  const first = steps.findIndex((step) => step.type === "ai_step");
  return first >= 0 && steps.slice(first + 1).some((step) => !FLOW_MARKERS.has(step.type ?? ""));
}

export const AI_STEP_BUTTON_NOTE = "בהפעלה בכפתור, הצעדים שאחרי צעד ה-AI לא ירוצו: הם רצים רק בהפעלה אוטומטית, אחרי תוצאת ה-AI.";

/** AUT-14 (719) ב: a run waiting for an AI step's result (its last logged step is an AI step still queued). */
export function waitingForAi(run: { status: string; steps: ReadonlyArray<{ action?: string | null; ai?: string | null }> }): boolean {
  const last = run.steps[run.steps.length - 1];
  return run.status === "waiting" && last?.action === "ai_step" && last.ai === "queued";
}

export const WAITING_FOR_AI_LABEL = "ממתין לתוצאת AI";

/** Item 17: the run step's ai_options {shown, total} (whole numbers, shown below total), else undefined. */
export function aiOptionsOf(value: unknown): { shown: number; total: number } | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { shown, total } = value as Record<string, unknown>;
  if (!Number.isInteger(shown) || !Number.isInteger(total)) return undefined;
  const s = shown as number;
  const t = total as number;
  return s >= 0 && t > s ? { shown: s, total: t } : undefined;
}

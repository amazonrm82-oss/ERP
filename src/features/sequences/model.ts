import { z } from "zod";

import { CAMPAIGN_WHATSAPP_FIELDS } from "@/features/campaigns/model";

// CMP-04: sequences. The rules live in the database (migration sequences: app.sequence_steps_problem, the runner, the send
// check); this file holds the labels, the step schema the editor sends and the pure helpers the screens share.

export const SEQUENCE_STATUSES = ["draft", "active", "paused", "archived"] as const;
export type SequenceStatus = (typeof SEQUENCE_STATUSES)[number];
export const SEQUENCE_STATUS_LABELS: Record<SequenceStatus, string> = {
  draft: "טיוטה",
  active: "פעיל",
  paused: "מושהה",
  archived: "בארכיון",
};
export const SEQUENCE_STATUS_TONES: Record<SequenceStatus, "neutral" | "accent" | "success" | "warning" | "danger"> = {
  draft: "neutral",
  active: "success",
  paused: "warning",
  archived: "danger",
};

export const SEQUENCE_OBJECTS = ["lead", "contact"] as const;
export type SequenceObject = (typeof SEQUENCE_OBJECTS)[number];

export const SEQUENCE_STEP_KINDS = ["email", "sms", "whatsapp", "task", "wait"] as const;
export type SequenceStepKind = (typeof SEQUENCE_STEP_KINDS)[number];
export const SEQUENCE_STEP_LABELS: Record<SequenceStepKind, string> = {
  email: "אימייל",
  sms: "SMS",
  whatsapp: "WhatsApp",
  task: "משימה לאחראי",
  wait: "המתנה",
};

// the database's limits (app.sequence_steps_problem)
export const SEQUENCE_MAX_STEPS = 20;
export const SEQUENCE_WAIT_MAX_DAYS = 90;
export const SEQUENCE_TASK_MAX_DUE_DAYS = 30;
export const SEQUENCE_ENROLL_CHUNK = 1000;
export const SEQUENCE_ACTIVE_MAX = 10000;

export const SEQUENCE_STOP_LABELS: Record<string, string> = {
  replied: "הלקוח ענה",
  status_changed: "הסטטוס השתנה",
  stage_changed: "עסקה עברה שלב",
  deal_closed: "עסקה נסגרה (זכייה או הפסד)",
  converted: "הליד הומר",
  consent_withdrawn: "ההסכמה בוטלה או שהכתובת נחסמה",
  consent: "אין הסכמה רשומה לדיוור",
  no_address: "אין כתובת בערוץ",
  template: "התבנית לא ניתנת לשליחה",
  whatsapp_unavailable: "WhatsApp לא זמין לעסק",
  variables: "חסר ערך למשתנה בתבנית",
  record_gone: "הרשומה נמחקה",
  manual: "הוסר ידנית",
  archived: "הרצף הועבר לארכיון",
  error: "שגיאה",
};

export const SEQUENCE_ENROLLMENT_LABELS: Record<string, string> = { active: "פעיל", completed: "הסתיים", stopped: "נעצר" };

const uuid = z.guid();
const whatsappField = z.enum(CAMPAIGN_WHATSAPP_FIELDS);

export const sequenceStepSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("email"), template_id: uuid }).strict(),
  z.object({ kind: z.literal("sms"), template_id: uuid }).strict(),
  z.object({ kind: z.literal("whatsapp"), template_id: uuid, fields: z.array(whatsappField).max(3) }).strict(),
  z
    .object({
      kind: z.literal("task"),
      title: z.string().trim().min(1, "כתבו כותרת למשימה.").max(200, "עד 200 תווים."),
      due_days: z.number().int().min(0).max(SEQUENCE_TASK_MAX_DUE_DAYS),
    })
    .strict(),
  z.object({ kind: z.literal("wait"), days: z.number().int().min(1).max(SEQUENCE_WAIT_MAX_DAYS) }).strict(),
]);
export type SequenceStep = z.infer<typeof sequenceStepSchema>;

export const sequenceStepsSchema = z
  .array(sequenceStepSchema)
  .max(SEQUENCE_MAX_STEPS, `עד ${SEQUENCE_MAX_STEPS} שלבים.`)
  .refine((steps) => steps.length === 0 || steps.some((s) => s.kind !== "wait"), "צריך לפחות שלב אחד שאינו המתנה.");

export const sequenceSchema = z
  .object({
    name: z.string().trim().min(1, "שם הרצף הוא שדה חובה.").max(120, "עד 120 תווים."),
    object_type: z.enum(SEQUENCE_OBJECTS),
    stop_on_reply: z.boolean(),
    stop_on_status: z.boolean(),
    steps: sequenceStepsSchema,
  })
  .strict();
export type SequenceInput = z.infer<typeof sequenceSchema>;

/** The stored steps as the editor reads them (anything that is not a valid step is dropped). */
export function readSteps(raw: unknown): SequenceStep[] {
  if (!Array.isArray(raw)) return [];
  const out: SequenceStep[] = [];
  for (const item of raw) {
    const parsed = sequenceStepSchema.safeParse(item);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

export function isSequenceStatus(value: unknown): value is SequenceStatus {
  return typeof value === "string" && (SEQUENCE_STATUSES as readonly string[]).includes(value);
}

/** One line per step, in plain Hebrew (template names given by id). */
export function stepSummary(step: SequenceStep, templateName: (id: string) => string): string {
  switch (step.kind) {
    case "email":
    case "sms":
    case "whatsapp":
      return `${SEQUENCE_STEP_LABELS[step.kind]}: ${templateName(step.template_id)}`;
    case "task":
      return `משימה: ${step.title}${step.due_days > 0 ? ` (לביצוע בעוד ${step.due_days} ימים)` : ""}`;
    case "wait":
      return step.days === 1 ? "המתנה של יום אחד" : `המתנה של ${step.days} ימים`;
  }
}

export const SEQUENCES_NOT_IN_PLAN = "רצפים אינם כלולים בחבילה הנוכחית (הם חלק מקמפיינים).";

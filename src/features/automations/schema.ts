import { z } from "zod";

import { BUSINESS_DAYS_FREE_MAX } from "@/features/calendar-days/business-days";

import { AI_STEP_INSTRUCTIONS_MAX, AI_STEP_MODES } from "./ai-step";
import { DEAL_NAME_MAX, NOTE_BODY_MAX, PROJECT_NAME_MAX } from "./create-records";
import { DATE_DIRECTIONS, DATE_TRIGGER_MAX_DAYS } from "./date-trigger";
import { CF_ALL_OPS, CF_NO_VALUE_OPS, isCfKey, isCfOp } from "./cf-conditions";
import { LINKS } from "./condition-match";
import { countLeaves, knownConditionKey, MAX_CONDITION_ITEMS, MAX_CONDITION_LEAVES, MAX_GROUP_ITEMS, type ConditionItem } from "./conditions";
import { CONDITIONS, PREPARE_DOCUMENT_TYPES, TASK_TYPES, TRIGGERS } from "./definitions";
import { MAX_FLOW_STEPS, MAX_PLAIN_STEPS, WAIT_UNITS, isBuilderFlowType } from "./flow";

const id = z.guid({ error: "יש לבחור ערך." });
const text = (max: number, missing: string) => z.string().trim().min(1, { error: missing }).max(max, { error: "הטקסט ארוך מדי." });

// AUT-05: the value of a gte/lte condition (as app.automation_condition_item_ok)
export const CONDITION_NUMBER = /^-?[0-9]+(\.[0-9]+)?$/;

// AUT-05: one condition of the builder (a field condition, "hours" or "weekday"; on = a linked record)
const conditionLeaf = z.object({
  key: z.string().refine(knownConditionKey),
  // the database keeps a condition's value up to 200 characters (app.automation_condition_item_ok)
  value: z.string().max(200, { error: "הערך בתנאי ארוך מדי." }).optional(),
  on: z.enum(LINKS).optional(),
  // AUT-15: a custom field condition's operator
  op: z.enum(CF_ALL_OPS).optional(),
});

// AUT-05: a list of conditions (the rule's own "if", and AUT-10's branch and until-wait conditions)
const conditionsList = z
  .array(z.union([z.object({ any: z.array(conditionLeaf).min(2, { error: "בקבוצת \"או\" יש לפחות 2 תנאים." }).max(MAX_GROUP_ITEMS, { error: `בקבוצת "או" עד ${MAX_GROUP_ITEMS} תנאים.` }) }), conditionLeaf]))
  .max(MAX_CONDITION_ITEMS, { error: `עד ${MAX_CONDITION_ITEMS} תנאים.` })
  .refine((items) => countLeaves(items as ConditionItem[]) <= MAX_CONDITION_LEAVES, { error: `עד ${MAX_CONDITION_LEAVES} תנאים בסך הכול, כולל אלה שבתוך קבוצות "או".` });
// AUT-10: a branch's or an until-wait's conditions (at least one)
const stepConditions = conditionsList.refine((items) => items.length > 0, { error: "יש להוסיף לפחות תנאי אחד לפיצול או להמתנה." });
// AUT-10 (owner (576) ב): a wait of 1 minute .. 365 days (the unit's own maximum is checked in toDbRule)
const waitFields = {
  // digits only, as the engine (app.automation_wait_interval refuses 5.0)
  amount: z
    .string({ error: "יש להזין משך המתנה." })
    .trim()
    .regex(/^[0-9]{1,6}$/, { error: "משך ההמתנה הוא מספר שלם." })
    .transform(Number)
    .pipe(z.number().int().min(1, { error: "משך ההמתנה הוא לפחות 1." }).max(525_600)),
  unit: z.enum(WAIT_UNITS, { error: "יש לבחור יחידת זמן להמתנה." }),
};

const actionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("create_task"),
    title: text(300, "יש לכתוב כותרת למשימה."),
    due_amount: z.coerce.number().int().min(0).max(10_000).default(0),
    due_unit: z.enum(["none", "minutes", "days", "business_days"]).default("none"),
    assign: z.enum(["owner", "user"]).default("owner"),
    user_id: id.optional(),
    task_type: z.enum(TASK_TYPES.map((t) => t.value)).default("todo"),
  }),
  z.object({
    type: z.literal("notify"),
    to: z.enum(["owner", "admins", "user"]),
    user_id: id.optional(),
    title: text(200, "יש לכתוב את נוסח ההתראה."),
  }),
  z.object({
    type: z.literal("assign_owner"),
    mode: z.enum(["user", "round_robin"]),
    user_id: id.optional(),
    team_id: id.optional(),
  }),
  z.object({ type: z.literal("add_tag"), tag_id: id }),
  // reason_id: required when the status is "not relevant" (checked against the organization's list in toDbRule)
  z.object({ type: z.literal("set_lead_status"), status_id: id, reason_id: id.optional() }),
  z.object({ type: z.literal("move_deal_stage"), stage_id: id }),
  // AUT-01: "cf:<key>" or a built-in field of BUILTIN_SET_FIELDS; the value as typed (empty = clear), read by the
  // field's own rules in toDbRule
  z.object({
    type: z.literal("set_field"),
    field: z.string().min(1, { error: "יש לבחור שדה." }).max(100),
    value: z.string().max(10_000, { error: "הערך ארוך מדי." }).optional(),
    // AUT-01 part B: a relative date on a date field ("calendar" or "business" days, 0..365 as typed)
    relative_unit: z.enum(["calendar", "business"]).optional(),
    relative_days: z.string().max(10, { error: "מספר הימים ארוך מדי." }).optional(),
  }),
  // AUT-02: a new deal for the record's customer; the amount in shekels as typed (empty = no amount)
  z.object({
    type: z.literal("create_deal"),
    name: z.string().trim().max(DEAL_NAME_MAX, { error: "שם העסקה ארוך מדי." }).optional(),
    pipeline_id: z.guid({ error: "יש לבחור תהליך מכירה." }),
    stage_id: id.optional(),
    amount: z.string().max(30, { error: "הסכום ארוך מדי." }).optional(),
    assign: z.enum(["owner", "user"]).default("owner"),
    user_id: id.optional(),
    // DEAL-08 follow-up: "1" = on (deal rules only)
    pipeline_source: z.enum(["", "1"]).optional(),
    copy_source: z.enum(["", "1"]).optional(),
  }),
  // AUT-02: a note on the record's timeline
  z.object({ type: z.literal("create_note"), body: text(NOTE_BODY_MAX, "יש לכתוב את ההערה.") }),
  // AUT-02 (rest): a draft quote from a quote template (checked against the business's templates and plan in toDbRule)
  // follow-up (owner, 26 October 2026): an optional owner of the quote (empty = the record's owner)
  z.object({ type: z.literal("create_quote"), template_id: z.guid({ error: "יש לבחור תבנית הצעת מחיר." }), owner_id: id.optional() }),
  // AUT-02 (rest): a project, plain or from a project template (checked against the business's templates and plan in toDbRule)
  z.object({
    type: z.literal("create_project"),
    template_id: id.optional(),
    name: z.string().trim().max(PROJECT_NAME_MAX, { error: "שם הפרויקט ארוך מדי." }).optional(),
    owner_id: id.optional(),
  }),
  // SMS-02: one SMS of an SMS template (checked against the business's templates in toDbRule)
  z.object({ type: z.literal("send_sms"), template_id: z.guid({ error: "יש לבחור תבנית SMS." }) }),
  // AUT-08: one email of an email template (checked against the business's templates in toDbRule)
  z.object({ type: z.literal("send_email"), template_id: z.guid({ error: "יש לבחור תבנית אימייל." }) }),
  // (821) א: one WhatsApp of an approved Cloud template (checked against the business's templates in toDbRule)
  // owner (881) ב: the message type of a utility template; (882) ב: a field per variable (checked in toDbRule and the database)
  z.object({
    type: z.literal("send_whatsapp"),
    template_id: z.guid({ error: "יש לבחור תבנית WhatsApp." }),
    message_type: z.string().max(40).optional(),
    field_1: z.string().max(40).optional(),
    field_2: z.string().max(40).optional(),
    field_3: z.string().max(40).optional(),
  }),
  // DOC-18: a task to issue one type of document (checked against the record type and the plan in toDbRule)
  z.object({ type: z.literal("prepare_document"), document_type: z.enum(PREPARE_DOCUMENT_TYPES, { error: "יש לבחור סוג מסמך." }) }),
  // AUT-14: summarize or classify the record through AI (the target field is checked against the business's fields in toDbRule)
  z.object({
    type: z.literal("ai_step"),
    mode: z.enum(AI_STEP_MODES, { error: "יש לבחור מה צעד ה-AI עושה." }),
    target: z.string().min(1, { error: "יש לבחור איפה לשמור את התוצאה." }).max(60),
    instructions: z.string().max(AI_STEP_INSTRUCTIONS_MAX * 2, { error: "ההנחיה ארוכה מדי." }).optional(),
  }),
  // AUT-09: one of the business's outgoing webhook destinations (checked against the business's live ones in toDbRule)
  z.object({ type: z.literal("call_webhook"), webhook_id: z.guid({ error: "יש לבחור כתובת webhook." }) }),
  // AUT-12: another rule of the business, of the same record type (checked against the business's rules in toDbRule)
  z.object({ type: z.literal("run_automation"), automation_id: z.guid({ error: "יש לבחור אוטומציה להפעלה." }) }),
  // AUT-10: waits and branches (the shape of the whole list is checked in toDbRule, flowProblem())
  z.object({ type: z.literal("wait"), ...waitFields }),
  z.object({ type: z.literal("wait_until"), ...waitFields, conditions: stepConditions }),
  z.object({ type: z.literal("wait_else") }),
  z.object({ type: z.literal("wait_end") }),
  z.object({ type: z.literal("branch_if"), conditions: stepConditions }),
  z.object({ type: z.literal("branch_elif"), conditions: stepConditions }),
  z.object({ type: z.literal("branch_else") }),
  z.object({ type: z.literal("branch_end") }),
]);

export type RuleAction = z.infer<typeof actionSchema>;

/** What the builder sends (as JSON in one form field). */
export const ruleSchema = z
  .object({
    name: text(80, "יש לתת שם לאוטומציה."),
    trigger: z.string().refine((key) => TRIGGERS.some((t) => t.key === key), { error: "יש לבחור מתי זה קורה." }),
    trigger_to: id.optional(),
    trigger_number: z.coerce.number().int().min(1).max(10_080).optional(),
    // AUT-03: a date trigger's field, direction and days (checked against the record type in toDbRule)
    trigger_field: z.string().max(100).optional(),
    trigger_direction: z.enum(DATE_DIRECTIONS).optional(),
    // HEB-04: a date rule by the Hebrew calendar
    trigger_calendar: z.enum(["hebrew"]).optional(),
    trigger_days: z.coerce.number({ error: "יש להזין מספר ימים." }).int({ error: "יש להזין מספר ימים שלם." }).min(0).max(DATE_TRIGGER_MAX_DAYS, { error: `עד ${DATE_TRIGGER_MAX_DAYS} ימים.` }).optional(),
    // AUT-03: "a field changed": the value to wait for (empty = any change; trigger_field names the field)
    trigger_value: z.string().max(200, { error: "הערך ארוך מדי." }).optional(),
    // AUT-03: "form submitted": one form (empty = any form)
    trigger_form_id: id.optional(),
    // AUT-03: "fixed schedule": daily or weekly, at HH:MM, on weekdays 0..6 (checked in toDbRule)
    trigger_frequency: z.enum(["daily", "weekly"]).optional(),
    trigger_time: z.string().max(5).optional(),
    trigger_weekdays: z.array(z.coerce.number().int().min(0).max(6)).max(7).optional(),
    // DOC-18 (471) ב: the document types the trigger is narrowed to (empty = every type; checked in toDbRule)
    trigger_doc_types: z.array(z.string().max(40)).max(10).optional(),
    // PAY-07: the minimum payment in shekels as typed (checked in toDbRule)
    trigger_min: z.string().max(30, { error: "הסכום ארוך מדי." }).optional(),
    // AUT-05: a condition, or an "or" group of conditions; a condition may test a linked record or the time
    conditions: conditionsList,
    // AUT-10: up to 60 steps with waits and branches; a rule without them keeps its 10 (superRefine)
    actions: z.array(actionSchema).min(1, { error: "יש להוסיף לפחות פעולה אחת." }).max(MAX_FLOW_STEPS, { error: `עד ${MAX_FLOW_STEPS} צעדים.` }),
  })
  .superRefine((rule, ctx) => {
    if (rule.actions.length > MAX_PLAIN_STEPS && !rule.actions.some((action) => isBuilderFlowType(action.type))) {
      ctx.addIssue({ code: "custom", path: ["actions"], message: `עד ${MAX_PLAIN_STEPS} פעולות.` });
    }
    rule.actions.forEach((action, index) => {
      const needsUser =
        ((action.type === "create_task" || action.type === "create_deal") && action.assign === "user") ||
        (action.type === "notify" && action.to === "user") ||
        (action.type === "assign_owner" && action.mode === "user");
      if (needsUser && !("user_id" in action && action.user_id)) {
        ctx.addIssue({ code: "custom", path: ["actions", index], message: "יש לבחור משתמש." });
      }
      // HEB-03: the engine accepts 0..60 business days
      if (action.type === "create_task" && action.due_unit === "business_days" && action.due_amount > BUSINESS_DAYS_FREE_MAX) {
        ctx.addIssue({ code: "custom", path: ["actions", index], message: `עד ${BUSINESS_DAYS_FREE_MAX} ימי עסקים.` });
      }
    });
    rule.conditions.forEach((item, index) => {
      const leaves = "any" in item ? item.any : [item];
      for (const condition of leaves) {
        const option = CONDITIONS.find((c) => c.key === condition.key);
        // AUT-15: a custom field condition needs a value only for an operator that compares with one
        const needsValue = isCfKey(condition.key)
          ? !(isCfOp(condition.op) && CF_NO_VALUE_OPS.includes(condition.op))
          : option
            ? option.input !== "none"
            : true;
        if (needsValue && !condition.value) {
          ctx.addIssue({ code: "custom", path: ["conditions", index], message: "יש לבחור ערך לתנאי." });
        }
        // a number comparison needs a number (the database checks the stored value the same way)
        if (option && (option.op as string === "gte" || option.op as string === "lte") && condition.value && !CONDITION_NUMBER.test(condition.value.replace(/[,\s₪]/g, ""))) {
          ctx.addIssue({ code: "custom", path: ["conditions", index], message: "יש להזין סכום תקין בתנאי." });
        }
      }
    });
  });

export type Rule = z.infer<typeof ruleSchema>;

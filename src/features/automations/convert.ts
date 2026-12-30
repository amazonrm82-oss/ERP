import { BUSINESS_DAYS_FREE_MAX } from "@/features/calendar-days/business-days";

import type { Json } from "@/lib/database.types";

import { conditionsFromDb, conditionsToDb, type ConditionItem } from "./conditions";
import { FLOW_PROBLEM_TEXT, MANUAL_WAIT_TEXT, WAIT_MAX, flowProblem, hasFlowBlocks } from "./flow";
import { DEBT_OVERDUE_MAX_DAYS, FEATURE_MISSING, TRIGGERS, docTypesProblem, isPrepareDocumentType, paymentLinkServiceOnly, triggerFlags, triggerOf, type Entity } from "./definitions";
import type { Lookups } from "./queries";
import type { Rule } from "./schema";
import { aiStepAction, aiStepDraft } from "./ai-step";
import { createDealAction, createDealDraft, createProjectAction, createProjectDraft, createQuoteAction, createQuoteDraft } from "./create-records";
import { dateTriggerConfig, dateTriggerDraft } from "./date-trigger";
import { fieldTriggerConfig } from "./field-trigger";
import { scheduleTriggerConfig, scheduleTriggerDraft } from "./schedule-trigger";
import { sendEmailAction, sendEmailDraft } from "./send-email";
import { sendSmsAction, sendSmsDraft } from "./send-sms";
import { sendWhatsappAction, sendWhatsappDraft } from "./send-whatsapp";
import { customDefinition, setFieldDraft, setFieldRelativeDraft, setFieldValue } from "./set-field";

export const REASON_REQUIRED = "יש לבחור סיבה לסטטוס \"לא רלוונטי\".";

/** A button rule runs only from a button, so only a button rule may run one (hint automation:run_manual). */
export const RUN_MANUAL_TEXT = "אוטומציה של כפתור רצה רק כשמישהו לוחץ על הכפתור, ולכן רק אוטומציה של כפתור יכולה להפעיל אותה.";

/** AUT-12 (owner (583) ב): a chaining, wait or branch step on a plan without automation_flows. */
export const FEATURE_MISSING_FLOWS = "שרשור אוטומציות, המתנה ופיצול לענפים אינם כלולים בחבילה הנוכחית.";
/** AUT-09: a new webhook step needs api_access and an owner or an admin (= the database's automation:webhook_admin). */
export const CALL_WEBHOOK_NOT_ALLOWED = "שליחה ל-webhook מוסיפים רק בעלים ומנהלי מערכת, בחבילה שכוללת API ו-webhooks יוצאים.";
/** AUT-09: the chosen destination is gone or switched off (= the database's automation:webhook). */
export const CALL_WEBHOOK_GONE = "כתובת ה-webhook שנבחרה נמחקה או כבויה. יש לבחור כתובת פעילה.";

/**
 * AUT-09 review: on a rule that holds a webhook step, only owners and admins change the trigger, the conditions or the
 * steps (taking webhook steps out stays open) (= the database's automation:webhook_admin).
 */
export const CALL_WEBHOOK_RULE_LOCKED =
  "בכלל שיש בו שליחה ל-webhook, רק בעלי העסק ומנהלי מערכת משנים את הטריגר, התנאים או הפעולות. אפשר לשנות את השם או להסיר את השליחה ל-webhook.";

/** jsonb equality: key order does not matter. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameJson(x, b[i]));
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a as object).sort();
    const kb = Object.keys(b as object).sort();
    return sameJson(ka, kb) && ka.every((k) => sameJson((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return false;
}

const isCallWebhook = (step: unknown) => !!step && typeof step === "object" && (step as Record<string, unknown>).type === "call_webhook";

/** = app.automation_actions_only_webhook_removed: the new steps are the old ones with only webhook steps taken out. */
export function onlyWebhookStepsRemoved(before: readonly unknown[], after: readonly unknown[]): boolean {
  let j = 0;
  for (const step of before) {
    if (j < after.length && sameJson(step, after[j])) j += 1;
    else if (!isCallWebhook(step)) return false;
  }
  return j === after.length;
}

/** A shekel amount as typed ("1,500", "₪ 99.90") in whole agorot, or null when it is not a non-negative amount. */
export function shekelsToAgorot(value: string): number | null {
  const shekels = Number(value.replace(/[,\s₪]/g, ""));
  if (value.trim() === "" || !Number.isFinite(shekels) || shekels < 0) return null;
  const agorot = Math.round(shekels * 100);
  return Number.isSafeInteger(agorot) ? agorot : null;
}

export type DbRule = {
  name: string;
  entity_type: Entity;
  trigger_type: string;
  trigger_config: Record<string, string | number | number[] | string[]>;
  conditions: Array<Record<string, Json>>;
  // AUT-01: a set_field step keeps the field's JSON value
  actions: Array<Record<string, Json>>;
};

/**
 * Builder rule -> the JSON the engine reads, after checking that every id it
 * names belongs to this organization (the lookups come from the user's own
 * organization through RLS). Returns an error message instead when it does not.
 */
export function toDbRule(rule: Rule, lookups: Lookups): DbRule | string {
  const trigger = TRIGGERS.find((t) => t.key === rule.trigger)!;
  const entity = trigger.entity;
  const has = (list: Array<{ id: string }>, id: string | undefined) => !id || list.some((item) => item.id === id);
  const stages = lookups.pipelines.flatMap((p) => p.stages);

  const trigger_config: DbRule["trigger_config"] = {};
  if (trigger.field) {
    trigger_config.field = trigger.field;
    if (rule.trigger_to) {
      const ok = trigger.field === "status_id" ? has(lookups.statuses, rule.trigger_to) : has(stages, rule.trigger_to);
      if (!ok) return "הערך שנבחר בטריגר כבר לא קיים.";
      trigger_config.to = rule.trigger_to;
    }
  }
  if (trigger.number) {
    trigger_config[trigger.number.key] = rule.trigger_number ?? trigger.number.default;
  }
  // AUT-03: any field of the record, optionally to a value
  if (trigger.anyField) {
    const config = fieldTriggerConfig(entity, { field: rule.trigger_field, to: rule.trigger_value }, lookups);
    if (typeof config === "string") return config;
    Object.assign(trigger_config, config);
  }
  // AUT-03: one form, or any
  if (trigger.form && rule.trigger_form_id) {
    if (!has(lookups.forms ?? [], rule.trigger_form_id)) return "הטופס שנבחר כבר לא קיים.";
    trigger_config.form_id = rule.trigger_form_id;
  }
  // AUT-03: a fixed schedule
  if (trigger.schedule) {
    const config = scheduleTriggerConfig({ frequency: rule.trigger_frequency, time: rule.trigger_time, days: rule.trigger_weekdays });
    if (typeof config === "string") return config;
    Object.assign(trigger_config, config);
  }
  if (trigger.date) {
    const config = dateTriggerConfig(entity, { field: rule.trigger_field, days: rule.trigger_days, direction: rule.trigger_direction, calendar: rule.trigger_calendar }, lookups);
    if (typeof config === "string") return config;
    Object.assign(trigger_config, config);
  }
  // PAY-07, AUT-04: a trigger of a module needs its plan flag
  const missing = triggerFlags(trigger.type).find((flag) => !lookups[flag]);
  if (missing) return FEATURE_MISSING[missing];
  // AUT-04 follow-up: days after the due date (0 = the day after it)
  if (trigger.overdue) {
    const days = rule.trigger_days ?? 0;
    if (days > DEBT_OVERDUE_MAX_DAYS) return `עד ${DEBT_OVERDUE_MAX_DAYS} ימים.`;
    trigger_config.days_overdue = days;
  }
  // DOC-18 (471) ב: an optional document-type filter (none chosen = every type)
  if (trigger.docTypes && rule.trigger_doc_types && rule.trigger_doc_types.length > 0) {
    if (docTypesProblem(trigger.type, rule.trigger_doc_types)) return "סוגי המסמכים שנבחרו אינם תקינים.";
    trigger_config.doc_types = rule.trigger_doc_types;
  }
  if (trigger.minAmount && rule.trigger_min?.trim()) {
    const agorot = shekelsToAgorot(rule.trigger_min);
    if (agorot === null) return "יש להזין סכום מינימלי תקין.";
    if (agorot > 0) trigger_config.min_agorot = agorot;
  }

  // AUT-05: "or" groups, linked records, working hours and the weekday
  const conditions = conditionsToDb(rule.conditions as ConditionItem[], entity, lookups);
  if (typeof conditions === "string") return conditions;

  const actions: DbRule["actions"] = [];
  for (const action of rule.actions) {
    if (action.type === "create_task") {
      if (action.assign === "user" && !has(lookups.members, action.user_id)) return "המשתמש שנבחר כבר לא פעיל.";
      const out: Record<string, string | number> = { type: "create_task", title: action.title, task_type: action.task_type, assign: action.assign };
      if (action.due_unit === "minutes") out.due_in_minutes = action.due_amount;
      if (action.due_unit === "days") out.due_in_days = action.due_amount;
      if (action.due_unit === "business_days") {
        if (action.due_amount > BUSINESS_DAYS_FREE_MAX) return `עד ${BUSINESS_DAYS_FREE_MAX} ימי עסקים.`;
        out.due_in_business_days = action.due_amount;
      }
      if (action.assign === "user" && action.user_id) out.user_id = action.user_id;
      actions.push(out);
    } else if (action.type === "notify") {
      if (action.to === "user" && !has(lookups.members, action.user_id)) return "המשתמש שנבחר כבר לא פעיל.";
      actions.push({ type: "notify", to: action.to, title: action.title, ...(action.to === "user" && action.user_id ? { user_id: action.user_id } : {}) });
    } else if (action.type === "assign_owner") {
      if (action.mode === "user" && !has(lookups.members, action.user_id)) return "המשתמש שנבחר כבר לא פעיל.";
      if (action.mode === "round_robin" && !has(lookups.teams, action.team_id)) return "הצוות שנבחר כבר לא קיים.";
      actions.push(
        action.mode === "user"
          ? { type: "assign_owner", mode: "user", user_id: action.user_id! }
          : { type: "assign_owner", mode: "round_robin", ...(action.team_id ? { team_id: action.team_id } : {}) },
      );
    } else if (action.type === "add_tag") {
      if (entity === "task") return "למשימות אין תגיות.";
      if (!has(lookups.tags, action.tag_id)) return "התגית שנבחרה כבר לא קיימת.";
      actions.push({ type: "add_tag", tag_id: action.tag_id });
    } else if (action.type === "set_lead_status") {
      if (entity !== "lead") return "שינוי סטטוס מתאים רק ללידים.";
      const status = lookups.statuses.find((s) => s.id === action.status_id);
      if (!status || status.kind === "converted") return "יש לבחור סטטוס שאינו 'הומר'.";
      if (status.kind === "disqualified") {
        // RVW-9: a rule that makes a lead "not relevant" says why, from the organization's list.
        // Owner, 13 October 2026: while the list is empty the rule is saved without a reason
        // (the engine leaves the reason empty); once the list has reasons, one is required.
        if (lookups.reasons.length === 0) {
          actions.push({ type: "set_lead_status", status_id: action.status_id });
          continue;
        }
        if (!action.reason_id) return REASON_REQUIRED;
        if (!has(lookups.reasons, action.reason_id)) return "הסיבה שנבחרה כבר לא ברשימה. יש לבחור סיבה אחרת.";
        actions.push({ type: "set_lead_status", status_id: action.status_id, reason_id: action.reason_id });
      } else {
        actions.push({ type: "set_lead_status", status_id: action.status_id });
      }
    } else if (action.type === "move_deal_stage") {
      if (entity !== "deal") return "העברת שלב מתאימה רק לעסקאות.";
      if (!has(stages, action.stage_id)) return "השלב שנבחר כבר לא קיים.";
      actions.push({ type: "move_deal_stage", stage_id: action.stage_id });
    } else if (action.type === "set_field") {
      const built = setFieldValue(entity, action.field, action.value ?? "", lookups, { unit: action.relative_unit, days: action.relative_days });
      if (typeof built === "string") return built;
      actions.push({ type: "set_field", field: action.field, value: built.value });
    } else if (action.type === "create_deal") {
      const built = createDealAction(entity, action, lookups);
      if (typeof built === "string") return built;
      actions.push(built);
    } else if (action.type === "create_note") {
      actions.push({ type: "create_note", body: action.body });
    } else if (action.type === "create_quote") {
      const built = createQuoteAction(entity, action, lookups);
      if (typeof built === "string") return built;
      actions.push(built);
    } else if (action.type === "create_project") {
      // one project step per rule (the engine makes one project per rule and record)
      if (actions.some((a) => a.type === "create_project")) return "אפשר רק פעולת יצירת פרויקט אחת בכלל.";
      const built = createProjectAction(entity, action, lookups);
      if (typeof built === "string") return built;
      actions.push(built);
    } else if (action.type === "send_sms") {
      const built = sendSmsAction(entity, action, lookups);
      if (typeof built === "string") return built;
      // LNK-05 (owner (416) א): a payment link reminder is a service message
      const serviceOnly = paymentLinkServiceOnly(trigger.type, lookups.smsTemplates?.find((t) => t.id === built.template_id)?.messageType);
      if (serviceOnly) return serviceOnly;
      actions.push(built);
    } else if (action.type === "send_email") {
      const built = sendEmailAction(entity, action, lookups);
      if (typeof built === "string") return built;
      const serviceOnly = paymentLinkServiceOnly(trigger.type, lookups.emailTemplates?.find((t) => t.id === built.template_id)?.messageType);
      if (serviceOnly) return serviceOnly;
      actions.push(built);
    } else if (action.type === "send_whatsapp") {
      // (821) א: an approved Cloud template; a payment rule names a utility template only (the database judges it again)
      const built = sendWhatsappAction(entity, trigger.type, action, lookups);
      if (typeof built === "string") return built;
      actions.push(built);
    } else if (action.type === "prepare_document") {
      // DOC-18: a task to issue the document, on a deal or a contact, with the documents key (app.automation_prepare_document)
      if (entity !== "deal" && entity !== "contact") return "הכנת מסמך מתאימה רק לעסקאות ולאנשי קשר.";
      if (!lookups.documents) return FEATURE_MISSING.documents;
      actions.push({ type: "prepare_document", document_type: action.document_type });
    } else if (action.type === "ai_step") {
      // AUT-14: the record type, the target field and the plan (the database judges them again on save)
      const built = aiStepAction(entity, action, lookups);
      if (typeof built === "string") return built;
      actions.push(built);
    } else if (action.type === "call_webhook") {
      // AUT-09 (owner (779) א): a live destination of the business, by an owner or an admin with api_access (the database
      // judges a new step again); a step the rule already holds is kept as it is
      // a copy beyond the number the rule held is a new step too (= the database's count rule)
      const heldCount = (lookups.storedActions ?? []).filter(
        (stored) => !!stored && typeof stored === "object" && (stored as Record<string, unknown>).type === "call_webhook" && (stored as Record<string, unknown>).webhook_id === action.webhook_id,
      ).length;
      const usedCount = actions.filter((a) => a.type === "call_webhook" && a.webhook_id === action.webhook_id).length;
      if (usedCount >= heldCount) {
        if (!lookups.callWebhook) return CALL_WEBHOOK_NOT_ALLOWED;
        if (!(lookups.webhooks ?? []).some((w) => w.id === action.webhook_id && w.isActive)) return CALL_WEBHOOK_GONE;
      }
      actions.push({ type: "call_webhook", webhook_id: action.webhook_id });
    } else if (action.type === "run_automation") {
      // AUT-12: an existing rule of the same record type (the database also refuses the rule itself)
      if (!lookups.automationFlows) return FEATURE_MISSING_FLOWS;
      const target = (lookups.automations ?? []).find((a) => a.id === action.automation_id);
      if (!target || target.entity !== entity) return "האוטומציה שנבחרה להפעלה לא קיימת או שהיא לסוג רשומה אחר.";
      // a button rule runs only from a button: only a button rule may name one (the database refuses it too)
      if (target.triggerType === "manual" && !trigger.manual) return RUN_MANUAL_TEXT;
      actions.push({ type: "run_automation", automation_id: action.automation_id });
    } else {
      // AUT-10: a wait (a fixed time, or until conditions hold) or a branch marker; all need automation_flows (583 ב)
      if (!lookups.automationFlows) return FEATURE_MISSING_FLOWS;
      const out: Record<string, Json> = { type: action.type === "wait_until" ? "wait" : action.type };
      if (action.type === "wait" || action.type === "wait_until") {
        if (trigger.manual) return MANUAL_WAIT_TEXT;
        if (action.amount > WAIT_MAX[action.unit]) return FLOW_PROBLEM_TEXT.wait;
        out.amount = action.amount;
        out.unit = action.unit;
      }
      if (action.type === "wait_until" || action.type === "branch_if" || action.type === "branch_elif") {
        const stored = conditionsToDb(action.conditions as ConditionItem[], entity, lookups);
        if (typeof stored === "string") return stored;
        if (stored.length === 0) return FLOW_PROBLEM_TEXT.conditions;
        out.conditions = stored as unknown as Json;
      }
      actions.push(out);
    }
  }
  // AUT-10: the whole list's shape (= app.automation_flow_parse)
  if (hasFlowBlocks(actions)) {
    const problem = flowProblem(actions);
    if (problem) return FLOW_PROBLEM_TEXT[problem];
  }

  // AUT-09 review: a rule that keeps a webhook step is changed (trigger, conditions, steps other than removing webhook
  // steps) only by an owner or an admin (= the database's rule; the switch is judged there)
  if (lookups.storedActions && !lookups.ruleAdmin && actions.some(isCallWebhook)) {
    const trigger0 = lookups.storedTrigger;
    if (
      (trigger0 && (trigger0.type !== trigger.type || !sameJson(trigger0.config ?? {}, trigger_config ?? {}))) ||
      !sameJson(lookups.storedConditions ?? [], conditions ?? []) ||
      (!sameJson(lookups.storedActions, actions) && !onlyWebhookStepsRemoved(lookups.storedActions, actions))
    ) {
      return CALL_WEBHOOK_RULE_LOCKED;
    }
  }

  return { name: rule.name, entity_type: entity, trigger_type: trigger.type, trigger_config, conditions, actions };
}

/** What the builder starts from when editing: a saved rule turned back into the builder's form values. */
export type BuilderInitial = {
  name: string;
  trigger: string;
  triggerTo: string;
  triggerNumber: string;
  // AUT-03: a date trigger's field, days and direction ("on" = the day itself)
  triggerField?: string;
  triggerDays?: string;
  triggerDirection?: string;
  // HEB-04
  triggerHebrew?: boolean;
  // PAY-07: the minimum payment in shekels ("" = any amount)
  triggerMin?: string;
  // DOC-18 (471) ב: the chosen document types ([] = every type)
  triggerDocTypes?: string[];
  // AUT-03: "a field changed" value (triggerField names the field), a form, a schedule
  triggerValue?: string;
  triggerFormId?: string;
  triggerFrequency?: string;
  triggerHour?: string;
  triggerMinute?: string;
  triggerWeekdays?: number[];
  conditions: ConditionItem[];
  actions: Array<Record<string, string>>;
};

const str = (value: unknown) => (value === undefined || value === null ? "" : String(value));
type DbConditions = Parameters<typeof conditionsFromDb>[0];

export function fromDbRule(
  rule: {
    name: string;
    entity: string;
    triggerType: string;
    triggerConfig: Record<string, unknown>;
    conditions: Array<Record<string, unknown>>;
    actions: Array<Record<string, unknown>>;
  },
  // AUT-01: to show a set_field value as typed (currency in shekels, date and time in the business's zone)
  set: { fields: Lookups["fields"]; timeZone?: string } = { fields: {} },
): BuilderInitial | null {
  const trigger = triggerOf(rule.entity, rule.triggerType, rule.triggerConfig);
  if (!trigger) return null;
  const conditions = conditionsFromDb(rule.conditions, trigger.entity, set.fields);
  const actions = rule.actions.flatMap((a): Array<Record<string, string>> => {
    switch (a.type) {
      case "create_task": {
        const unit =
          typeof a.due_in_business_days === "number"
            ? "business_days"
            : a.due_in_minutes !== undefined
              ? "minutes"
              : a.due_in_days !== undefined
                ? "days"
                : "none";
        return [
          {
            type: "create_task",
            title: str(a.title),
            due_unit: unit,
            due_amount:
              unit === "business_days"
                ? str(a.due_in_business_days)
                : unit === "minutes"
                  ? str(a.due_in_minutes)
                  : unit === "days"
                    ? str(a.due_in_days)
                    : "0",
            assign: str(a.assign) || "owner",
            user_id: str(a.user_id),
            task_type: str(a.task_type) || "todo",
          },
        ];
      }
      case "notify":
        return [{ type: "notify", to: str(a.to) || "owner", user_id: str(a.user_id), title: str(a.title) }];
      case "assign_owner":
        return [{ type: "assign_owner", mode: str(a.mode) || "round_robin", user_id: str(a.user_id), team_id: str(a.team_id) }];
      case "add_tag":
        return [{ type: "add_tag", tag_id: str(a.tag_id) }];
      case "set_lead_status":
        return [{ type: "set_lead_status", status_id: str(a.status_id), reason_id: str(a.reason_id) }];
      case "move_deal_stage":
        return [{ type: "move_deal_stage", stage_id: str(a.stage_id) }];
      case "set_field": {
        const field = str(a.field);
        const relative = setFieldRelativeDraft(a.value);
        return [{ type: "set_field", field, value: setFieldDraft(customDefinition(trigger.entity, field, set), a.value, set.timeZone), ...relative }];
      }
      case "create_deal":
        return [createDealDraft(a)];
      case "create_note":
        return [{ type: "create_note", body: str(a.body) }];
      case "create_quote":
        return [createQuoteDraft(a)];
      case "create_project":
        return [createProjectDraft(a)];
      case "send_sms":
        return [sendSmsDraft(a)];
      case "send_email":
        return [sendEmailDraft(a)];
      case "send_whatsapp":
        return [sendWhatsappDraft(a)];
      case "prepare_document":
        return [{ type: "prepare_document", document_type: isPrepareDocumentType(a.document_type) ? a.document_type : "" }];
      case "run_automation":
        return [{ type: "run_automation", automation_id: str(a.automation_id) }];
      case "call_webhook":
        return [{ type: "call_webhook", webhook_id: str(a.webhook_id) }];
      case "ai_step":
        return [aiStepDraft(a)];
      // AUT-10: a wait with conditions is the builder's "wait until"; conditions travel as JSON in the draft
      case "wait":
        return [
          Array.isArray(a.conditions)
            ? { type: "wait_until", amount: str(a.amount), unit: str(a.unit), conditions: JSON.stringify(conditionsFromDb(a.conditions as DbConditions, trigger.entity, set.fields)) }
            : { type: "wait", amount: str(a.amount), unit: str(a.unit) },
        ];
      case "branch_if":
      case "branch_elif":
        return [{ type: a.type, conditions: JSON.stringify(conditionsFromDb(Array.isArray(a.conditions) ? (a.conditions as DbConditions) : [], trigger.entity, set.fields)) }];
      case "wait_else":
      case "wait_end":
      case "branch_else":
      case "branch_end":
        return [{ type: a.type }];
      default:
        return [];
    }
  });
  const date = trigger.date ? dateTriggerDraft(rule.triggerConfig) : null;
  const schedule = trigger.schedule ? scheduleTriggerDraft(rule.triggerConfig) : null;
  return {
    name: rule.name,
    trigger: trigger.key,
    triggerTo: trigger.field ? str(rule.triggerConfig.to) : "",
    triggerNumber: trigger.number ? str(rule.triggerConfig[trigger.number.key] ?? trigger.number.default) : "",
    ...(date ? { triggerField: date.field, triggerDays: date.days, triggerDirection: date.direction, triggerHebrew: date.hebrew } : {}),
    ...(trigger.anyField ? { triggerField: str(rule.triggerConfig.field), triggerValue: str(rule.triggerConfig.to) } : {}),
    ...(trigger.form ? { triggerFormId: str(rule.triggerConfig.form_id) } : {}),
    ...(schedule
      ? { triggerFrequency: schedule.frequency, triggerHour: schedule.hour, triggerMinute: schedule.minute, triggerWeekdays: schedule.days }
      : {}),
    ...(trigger.overdue ? { triggerDays: typeof rule.triggerConfig.days_overdue === "number" ? String(rule.triggerConfig.days_overdue) : "0" } : {}),
    ...(trigger.docTypes
      ? {
          triggerDocTypes: Array.isArray(rule.triggerConfig.doc_types)
            ? (rule.triggerConfig.doc_types as unknown[]).filter((item): item is string => typeof item === "string")
            : [],
        }
      : {}),
    ...(trigger.minAmount
      ? { triggerMin: typeof rule.triggerConfig.min_agorot === "number" ? String(rule.triggerConfig.min_agorot / 100) : "" }
      : {}),
    conditions,
    actions,
  };
}

/**
 * RVW-9: the actions of a saved rule that make a lead "not relevant" without a
 * usable reason: none was set (rules saved before the reason was required), or
 * the reason is no longer an active one of the list. Such a rule still runs and
 * leaves the reason empty; the screens remind the admin to complete it.
 * While the organization's list is empty there is nothing to pick, so nothing is
 * reported (owner, 13 October 2026); the builder says the list is empty instead.
 * Returns the 0-based positions of those actions.
 */
export function actionsMissingReason(actions: Array<Record<string, unknown>>, lookups: Pick<Lookups, "statuses" | "reasons">): number[] {
  if (lookups.reasons.length === 0) return [];
  return actions.flatMap((action, index) => {
    if (action.type !== "set_lead_status") return [];
    const status = lookups.statuses.find((s) => s.id === action.status_id);
    if (status?.kind !== "disqualified") return [];
    return lookups.reasons.some((r) => r.id === action.reason_id) ? [] : [index];
  });
}

// The automation builder's drafts: one step of the rule as the form holds it (every value a string, a branch's or an
// until-wait's conditions as JSON), and what the builder sends for it. AUT-13: each draft carries a key of its own
// (DRAFT_KEY) so the visual builder's cards keep their state when steps move; it is never sent.

import { conditionsPayload, type ConditionItem } from "./conditions";
import type { BuilderInitial } from "./convert";
import { DOC_TYPE_TRIGGERS, TRIGGERS, type ActionType } from "./definitions";
import type { BuilderFlowType } from "./flow";

export type Draft = Record<string, string>;

/** The draft's own key in the builder (dropped from what is sent). */
export const DRAFT_KEY = "_key";

let lastKey = 0;
/** A key for a new draft, unique in this page. */
export function newDraftKey(): string {
  lastKey += 1;
  return `s${lastKey}`;
}

/** A saved step opened in the builder: its fields over a blank step of its type, with a key. */
export function draftOf(step: Record<string, string>): Draft {
  return { ...blankAction(step.type as ActionType | BuilderFlowType), ...step, [DRAFT_KEY]: newDraftKey() };
}

/** AUT-10: a branch's or an until-wait's conditions, kept as JSON in the draft. */
export function draftConditions(draft: Draft): ConditionItem[] {
  try {
    const parsed: unknown = JSON.parse(draft.conditions || "[]");
    return Array.isArray(parsed) ? (parsed as ConditionItem[]) : [];
  } catch {
    return [];
  }
}

/** What the builder sends for one step: empty values dropped, a flow step's conditions as the list. */
export function stepPayload(draft: Draft): Record<string, unknown> {
  const out: Record<string, unknown> = clean(draft);
  if (draft.type === "wait_until" || draft.type === "branch_if" || draft.type === "branch_elif") {
    out.conditions = conditionsPayload(draftConditions(draft));
  }
  return out;
}

export function blankAction(type: ActionType | BuilderFlowType): Draft {
  return { ...blankFields(type), [DRAFT_KEY]: newDraftKey() };
}

function blankFields(type: ActionType | BuilderFlowType): Draft {
  switch (type) {
    // AUT-10: waits and branches
    case "wait":
      return { type, amount: "1", unit: "days" };
    case "wait_until":
      return { type, amount: "3", unit: "days", conditions: "[]" };
    case "branch_if":
    case "branch_elif":
      return { type, conditions: "[]" };
    case "wait_else":
    case "wait_end":
    case "branch_else":
    case "branch_end":
      return { type };
    case "create_task":
      return { type, title: "", due_amount: "0", due_unit: "none", assign: "owner", user_id: "", task_type: "todo" };
    case "notify":
      return { type, to: "owner", user_id: "", title: "" };
    case "assign_owner":
      return { type, mode: "round_robin", user_id: "", team_id: "" };
    case "add_tag":
      return { type, tag_id: "" };
    case "set_lead_status":
      return { type, status_id: "", reason_id: "" };
    case "move_deal_stage":
      return { type, stage_id: "" };
    case "set_field":
      return { type, field: "", value: "", relative_unit: "", relative_days: "" };
    case "create_deal":
      return { type, name: "", pipeline_id: "", stage_id: "", amount: "", assign: "owner", user_id: "", pipeline_source: "", copy_source: "" };
    case "create_note":
      return { type, body: "" };
    case "create_quote":
      return { type, template_id: "", owner_id: "" };
    case "create_project":
      return { type, template_id: "", name: "", owner_id: "" };
    case "send_sms":
      return { type, template_id: "" };
    case "send_email":
      return { type, template_id: "" };
    case "send_whatsapp":
      // owner (881) ב, (882) ב: a service message by default, the fixed order of the variables until the builder changes it
      return { type, template_id: "", message_type: "requested_document", field_1: "first_name", field_2: "business_name", field_3: "owner_name" };
    case "prepare_document":
      return { type, document_type: "" };
    case "run_automation":
      return { type, automation_id: "" };
    case "ai_step":
      return { type, mode: "summarize", target: "note", instructions: "" };
    case "call_webhook":
      return { type, webhook_id: "" };
  }
}

/** Drops empty optional ids so the server schema sees "not chosen" rather than "". */
function clean(draft: Draft): Record<string, string> {
  return Object.fromEntries(Object.entries(draft).filter(([key, value]) => value !== "" && key !== DRAFT_KEY));
}


/** The builder's whole form state (what the page holds while a rule is edited). */
export type BuilderState = {
  name: string;
  triggerKey: string;
  triggerTo: string;
  triggerNumber: string;
  dateField: string;
  dateDirection: string;
  dateDays: string;
  // HEB-04: the date rule by the Hebrew calendar
  dateHebrew?: boolean;
  overdueDays: string;
  triggerMin: string;
  docTypes: string[];
  watchValue: string;
  formId: string;
  frequency: string;
  hour: string;
  minute: string;
  weekdays: number[];
  conditions: ConditionItem[];
  actions: Draft[];
};

/** The state the builder starts from for a saved rule (the same defaults as the builder's own). */
export function stateFromInitial(initial: BuilderInitial | null | undefined): BuilderState {
  return {
    name: initial?.name ?? "",
    triggerKey: initial?.trigger ?? TRIGGERS[0].key,
    triggerTo: initial?.triggerTo ?? "",
    triggerNumber: initial?.triggerNumber ?? "",
    dateField: initial?.triggerField ?? "",
    dateDirection: initial?.triggerDirection ?? "before",
    dateDays: initial?.triggerDays ?? "1",
    dateHebrew: initial?.triggerHebrew ?? false,
    overdueDays: initial?.triggerDays ?? "0",
    triggerMin: initial?.triggerMin ?? "",
    docTypes: initial?.triggerDocTypes ?? [],
    watchValue: initial?.triggerValue ?? "",
    formId: initial?.triggerFormId ?? "",
    frequency: initial?.triggerFrequency ?? "daily",
    hour: initial?.triggerHour ?? "09",
    minute: initial?.triggerMinute ?? "00",
    weekdays: initial?.triggerWeekdays ?? [0, 1, 2, 3, 4],
    conditions: initial?.conditions ?? [],
    actions: initial?.actions.length ? initial.actions.map(draftOf) : [blankAction("create_task")],
  };
}

/** What the builder sends (the "rule" field, before JSON): one place, so the server can rebuild a saved rule's form. */
export function rulePayload(s: BuilderState): Record<string, unknown> {
  const trigger = TRIGGERS.find((t) => t.key === s.triggerKey)!;
  const docTypes = s.docTypes.filter((type) => (DOC_TYPE_TRIGGERS[trigger.type] ?? []).includes(type));
  return {
    name: s.name,
    trigger: s.triggerKey,
    ...(s.triggerTo ? { trigger_to: s.triggerTo } : {}),
    ...(trigger.number && s.triggerNumber ? { trigger_number: s.triggerNumber } : {}),
    ...(trigger.date
      ? {
          trigger_field: s.dateField,
          trigger_direction: s.dateDirection,
          ...(s.dateDirection === "on" ? {} : { trigger_days: s.dateDays }),
          ...(s.dateHebrew ? { trigger_calendar: "hebrew" } : {}),
        }
      : {}),
    ...(trigger.minAmount && s.triggerMin.trim() ? { trigger_min: s.triggerMin } : {}),
    ...(trigger.overdue ? { trigger_days: s.overdueDays.trim() || "0" } : {}),
    ...(trigger.docTypes && docTypes.length > 0 ? { trigger_doc_types: docTypes } : {}),
    ...(trigger.anyField ? { trigger_field: s.dateField, ...(s.watchValue ? { trigger_value: s.watchValue } : {}) } : {}),
    ...(trigger.form && s.formId ? { trigger_form_id: s.formId } : {}),
    ...(trigger.schedule
      ? { trigger_frequency: s.frequency, trigger_time: `${s.hour}:${s.minute}`, ...(s.frequency === "weekly" ? { trigger_weekdays: s.weekdays } : {}) }
      : {}),
    conditions: conditionsPayload(s.conditions),
    actions: s.actions.map(stepPayload),
  };
}

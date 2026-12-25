import type { Json } from "@/lib/database.types";

import type { Entity, TriggerType } from "./definitions";
import { serviceOnlyTrigger } from "./definitions";

// (821) א: a step that queues one WhatsApp of the business's Meta-approved Cloud template to the rule's record (a lead or a
// contact; a deal: its contact). The engine (app.run_automation_actions -> app.automation_send_whatsapp, migration
// whatsapp_automatic) reads the template within the rule's business when the rule runs and judges it again (approved, utility
// or marketing, at most 3 values, never a template the system sends itself); the composer judges it a third time at send time.
// Owner (882) ב: the builder maps each variable to a field of a closed list (WHATSAPP_AUTOMATION_FIELDS =
// app.whatsapp_automation_field_keys()); a step without `fields` keeps the fixed order: {{1}} the customer's first name,
// {{2}} the business's name, {{3}} the record's owner. Owner (881) ב: a utility template goes as "requested_document" or,
// for a payment recorder, "collection".

/** = errors.ts "feature:whatsapp_inbox" (the step is offered and saved only with the plan's WhatsApp key). */
export const WHATSAPP_NOT_IN_PLAN = "WhatsApp אינו כלול בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\".";

/** = errors.ts "automation:whatsapp_service": a payment rule's WhatsApp is a service (utility) template. */
export const WHATSAPP_SERVICE_ONLY =
  "הודעת WhatsApp מכלל של קישור תשלום או של חיוב חוזר שנכשל נשלחת רק מתבנית שירות (Utility), לא מתבנית שיווקית. בחרו תבנית אחרת.";

/** = errors.ts "automation:whatsapp_template". */
export const WHATSAPP_TEMPLATE_NOT_AUTOMATIC =
  "התבנית שנבחרה לא נשלחת מאוטומציה: רק תבנית שירות או שיווק עם עד 3 משתנים, שאינה משמשת להודעה אוטומטית של המערכת. בחרו תבנית אחרת.";

/** = errors.ts "automation:whatsapp_collection". */
export const WHATSAPP_COLLECTION_NEEDS_PAYMENTS = "שלב WhatsApp מסוג גבייה נשמר רק על ידי מי שמורשה לרשום תשלומים. בחרו סוג הודעה אחר או בקשו ממי שרושם תשלומים לשמור את הכלל.";

/** = errors.ts "automation:whatsapp_fields". */
export const WHATSAPP_FIELDS_INVALID = "לכל משתנה בתבנית צריך לבחור שדה אחד מהרשימה, בדיוק כמספר המשתנים בתבנית. שם העסקה מתאים רק לכלל של עסקאות. בחרו שדה לכל משתנה.";

/** Owner (882) ב: the fields a variable may take (= app.whatsapp_automation_field_keys(), the migration's closed list). */
export const WHATSAPP_AUTOMATION_FIELDS = ["first_name", "full_name", "business_name", "business_phone", "owner_name", "deal_name", "today"] as const;
export type WhatsappAutomationField = (typeof WHATSAPP_AUTOMATION_FIELDS)[number];
export const WHATSAPP_AUTOMATION_FIELD_LABELS: Record<WhatsappAutomationField, string> = {
  first_name: "שם פרטי של הלקוח",
  full_name: "שם מלא של הלקוח",
  business_name: "שם העסק",
  business_phone: "טלפון העסק",
  owner_name: "האחראי על הרשומה",
  deal_name: "שם העסקה",
  today: "תאריך היום",
};
/** 021637's fixed order (a step without `fields`). */
export const WHATSAPP_DEFAULT_FIELDS: readonly WhatsappAutomationField[] = ["first_name", "business_name", "owner_name"];
export function isWhatsappAutomationField(value: unknown): value is WhatsappAutomationField {
  return typeof value === "string" && (WHATSAPP_AUTOMATION_FIELDS as readonly string[]).includes(value);
}
/** The fields a rule of this record type offers (the deal's name only on a deal rule). */
export function whatsappFieldsFor(entity: Entity): WhatsappAutomationField[] {
  return WHATSAPP_AUTOMATION_FIELDS.filter((f) => f !== "deal_name" || entity === "deal");
}

/** Owner (881) ב: the message types of a utility template's step. */
export const WHATSAPP_STEP_TYPES = ["requested_document", "collection"] as const;
export const WHATSAPP_STEP_TYPE_LABELS: Record<(typeof WHATSAPP_STEP_TYPES)[number], string> = {
  requested_document: "הודעת שירות (מסמך או מידע שהלקוח ביקש)",
  collection: "גבייה (תזכורת לתשלום)",
};

/** The record types a "send WhatsApp" step fits. */
export const SEND_WHATSAPP_ENTITIES: readonly Entity[] = ["lead", "contact", "deal"];

/** The most values an automation fills (= app.whatsapp_automation_values). */
export const WHATSAPP_AUTOMATION_MAX_VARIABLES = 3;

export type WhatsappStepTemplate = {
  id: string;
  name: string;
  category: string;
  status: string;
  variables: number;
  /** a template the system sends itself (a punch card notice, a meeting or collection message) */
  system: boolean;
};

/** Whether an automation may name the template (= app.automations_whatsapp_step_check). */
export function whatsappStepFits(t: WhatsappStepTemplate): boolean {
  return (t.category === "utility" || t.category === "marketing") && t.variables <= WHATSAPP_AUTOMATION_MAX_VARIABLES && !t.system;
}

/** The templates the builder offers: approved ones an automation sends, plus the step's current one. */
export function offeredWhatsappTemplates(templates: readonly WhatsappStepTemplate[], current?: string, serviceOnly = false): WhatsappStepTemplate[] {
  return templates.filter(
    (t) =>
      (whatsappStepFits(t) && t.status === "approved" && (!serviceOnly || t.category === "utility")) ||
      (current !== undefined && current !== "" && t.id === current),
  );
}

/** The builder's "send WhatsApp" values -> the stored action, or a Hebrew message. */
export function sendWhatsappAction(
  entity: Entity,
  trigger: TriggerType,
  input: { template_id: string; message_type?: string; field_1?: string; field_2?: string; field_3?: string },
  lookups: {
    whatsapp?: boolean;
    whatsappTemplates?: readonly WhatsappStepTemplate[];
    canRecordPayments?: boolean;
    collection?: boolean;
    documents?: boolean;
    payments?: boolean;
  },
): Record<string, Json> | string {
  if (!lookups.whatsapp) return WHATSAPP_NOT_IN_PLAN;
  if (!SEND_WHATSAPP_ENTITIES.includes(entity)) return "הודעת WhatsApp נשלחת רק לליד, לאיש קשר או לאיש הקשר של עסקה.";
  const template = (lookups.whatsappTemplates ?? []).find((t) => t.id === input.template_id);
  if (!template) return "התבנית שנבחרה כבר לא קיימת.";
  if (!whatsappStepFits(template)) return WHATSAPP_TEMPLATE_NOT_AUTOMATIC;
  if (serviceOnlyTrigger(trigger) && template.category !== "utility") return WHATSAPP_SERVICE_ONLY;
  const action: Record<string, Json> = { type: "send_whatsapp", template_id: input.template_id };
  // (881) ב: collection only on a utility template, for a payment recorder, with the keys collection needs
  const type = input.message_type ?? "";
  if (type !== "" && type !== "requested_document") {
    if (type !== "collection" || template.category !== "utility") return WHATSAPP_TEMPLATE_NOT_AUTOMATIC;
    if (!lookups.collection) return "גבייה אינה כלולה בחבילה הנוכחית.";
    if (!lookups.documents || !lookups.payments) return "גבייה דורשת רישום מסמכים ותשלומים בחבילה.";
    if (!lookups.canRecordPayments) return WHATSAPP_COLLECTION_NEEDS_PAYMENTS;
    action.message_type = "collection";
  }
  // (882) ב: one field per variable; the fixed order is stored as no `fields` (021637's steps read the same)
  const picked = [input.field_1, input.field_2, input.field_3].slice(0, template.variables).map((f) => f ?? "");
  if (picked.some((f) => f !== "")) {
    if (picked.some((f) => !isWhatsappAutomationField(f) || !whatsappFieldsFor(entity).includes(f))) return WHATSAPP_FIELDS_INVALID;
    if (picked.some((f, i) => f !== WHATSAPP_DEFAULT_FIELDS[i])) action.fields = picked;
  }
  return action;
}

/** A stored "send WhatsApp" action -> the builder's values (a step without fields shows the fixed order). */
export function sendWhatsappDraft(action: Record<string, unknown>): Record<string, string> {
  const fields = Array.isArray(action.fields) ? action.fields : [];
  const field = (i: number) => (typeof fields[i] === "string" ? (fields[i] as string) : WHATSAPP_DEFAULT_FIELDS[i]);
  return {
    type: "send_whatsapp",
    template_id: typeof action.template_id === "string" ? action.template_id : "",
    message_type: action.message_type === "collection" ? "collection" : "requested_document",
    field_1: field(0),
    field_2: field(1),
    field_3: field(2),
  };
}

/** `"<template>"` for a rule's description. */
export function describeSendWhatsapp(action: Record<string, unknown>, lookups: { whatsappTemplates?: readonly WhatsappStepTemplate[] }): string {
  const name = (lookups.whatsappTemplates ?? []).find((t) => t.id === action.template_id)?.name;
  const fields = Array.isArray(action.fields) ? action.fields.filter(isWhatsappAutomationField).map((f) => WHATSAPP_AUTOMATION_FIELD_LABELS[f]) : [];
  return (
    (name ? `"${name}"` : "תבנית שנמחקה") +
    (action.message_type === "collection" ? " (גבייה)" : "") +
    (fields.length > 0 ? `, משתנים: ${fields.join(", ")}` : "")
  );
}

import type { Json } from "@/lib/database.types";

import type { Entity, TriggerType } from "./definitions";
import { serviceOnlyTrigger } from "./definitions";

// (821) א: a step that queues one WhatsApp of the business's Meta-approved Cloud template to the rule's record (a lead or a
// contact; a deal: its contact). The engine (app.run_automation_actions -> app.automation_send_whatsapp, migration
// whatsapp_automatic) reads the template within the rule's business when the rule runs and judges it again (approved, utility
// or marketing, at most 3 values, never a template the system sends itself); the composer judges it a third time at send time.
// The values are filled in order: {{1}} the customer's first name, {{2}} the business's name, {{3}} the record's owner.

/** = errors.ts "feature:whatsapp_inbox" (the step is offered and saved only with the plan's WhatsApp key). */
export const WHATSAPP_NOT_IN_PLAN = "WhatsApp אינו כלול בחבילה הנוכחית. בעלי העסק רואים את השימוש ב\"הגדרות > חבילה ושימוש\".";

/** = errors.ts "automation:whatsapp_service": a payment rule's WhatsApp is a service (utility) template. */
export const WHATSAPP_SERVICE_ONLY =
  "הודעת WhatsApp מכלל של קישור תשלום או של חיוב חוזר שנכשל נשלחת רק מתבנית שירות (Utility), לא מתבנית שיווקית. בחרו תבנית אחרת.";

/** = errors.ts "automation:whatsapp_template". */
export const WHATSAPP_TEMPLATE_NOT_AUTOMATIC =
  "התבנית שנבחרה לא נשלחת מאוטומציה: רק תבנית שירות או שיווק עם עד 3 משתנים, שאינה משמשת להודעה אוטומטית של המערכת. בחרו תבנית אחרת.";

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
  input: { template_id: string },
  lookups: { whatsapp?: boolean; whatsappTemplates?: readonly WhatsappStepTemplate[] },
): Record<string, Json> | string {
  if (!lookups.whatsapp) return WHATSAPP_NOT_IN_PLAN;
  if (!SEND_WHATSAPP_ENTITIES.includes(entity)) return "הודעת WhatsApp נשלחת רק לליד, לאיש קשר או לאיש הקשר של עסקה.";
  const template = (lookups.whatsappTemplates ?? []).find((t) => t.id === input.template_id);
  if (!template) return "התבנית שנבחרה כבר לא קיימת.";
  if (!whatsappStepFits(template)) return WHATSAPP_TEMPLATE_NOT_AUTOMATIC;
  if (serviceOnlyTrigger(trigger) && template.category !== "utility") return WHATSAPP_SERVICE_ONLY;
  return { type: "send_whatsapp", template_id: input.template_id };
}

/** A stored "send WhatsApp" action -> the builder's values. */
export function sendWhatsappDraft(action: Record<string, unknown>): Record<string, string> {
  return { type: "send_whatsapp", template_id: typeof action.template_id === "string" ? action.template_id : "" };
}

/** `"<template>"` for a rule's description. */
export function describeSendWhatsapp(action: Record<string, unknown>, lookups: { whatsappTemplates?: readonly WhatsappStepTemplate[] }): string {
  const name = (lookups.whatsappTemplates ?? []).find((t) => t.id === action.template_id)?.name;
  return name ? `"${name}"` : "תבנית שנמחקה";
}

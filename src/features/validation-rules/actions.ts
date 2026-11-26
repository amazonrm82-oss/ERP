"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { conditionBuiltinChoices } from "@/features/custom-fields/condition-queries";
import { listFieldDefinitions } from "@/features/custom-fields/queries";
import { FIELD_OBJECTS, type FieldObject } from "@/features/custom-fields/types";
import { orgHasFeature } from "@/features/settings/queries";
import { actionContext } from "@/lib/action-context";
import { INVALID_ARGS, booleanArg, validArg } from "@/lib/action-args";
import { fail, formValues, ok, FORM_INVALID, type ActionResult, type FormState } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";

import { validationRulesPath } from "./paths";
import { listValidationRules } from "./queries";
import { buildPart, cleanMessage, ruleFieldChoices, ruleJudged, VALIDATION_PARTS_MAX, type RuleFieldTypes, type RulePart, type ValidationRule } from "./rules";

// FLD-11: owners and admins of a writable business whose plan holds `validation_rules` add, switch and remove rules;
// RLS and the database's guard refuse everyone else (0 rows / 42501 / feature:validation_rules).

const objectArg = z.enum(FIELD_OBJECTS);

export async function addValidationRuleAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const text = (name: string) => {
    const value = formData.get(name);
    return typeof value === "string" ? value : "";
  };
  const objectType = text("object_type");
  if (!validArg(objectArg, objectType)) return fail(INVALID_ARGS);
  const count = Math.min(VALIDATION_PARTS_MAX, Math.max(1, Number.parseInt(text("parts"), 10) || 1));
  const [definitions, builtins] = await Promise.all([listFieldDefinitions(orgId, objectType), conditionBuiltinChoices(orgId, objectType)]);
  const choices = ruleFieldChoices(objectType, definitions, builtins);
  const fieldErrors: Record<string, string> = {};
  const conditions: RulePart[] = [];
  for (let i = 0; i < count; i += 1) {
    const values = formData.getAll(`value_${i}`).filter((value): value is string => typeof value === "string" && value !== "");
    const built = buildPart(choices, definitions, { field: text(`field_${i}`), op: text(`op_${i}`), values, text: text(`text_${i}`) });
    if (!built.ok) fieldErrors[`part_${i}`] = built.message;
    else conditions.push(built.part);
  }
  const message = cleanMessage(text("message"));
  if (!message.ok) fieldErrors.message = message.message;
  if (Object.keys(fieldErrors).length > 0 || !message.ok) {
    return fail(FORM_INVALID, { fieldErrors, values: formValues(formData) });
  }
  const { error } = await context.supabase
    .from("validation_rules")
    .insert({ organization_id: orgId, object_type: objectType, conditions, message: message.message });
  if (error) {
    return fail(dbErrorMessage(error, "לא הצלחנו להוסיף את הכלל. נסו שוב."), { values: formValues(formData) });
  }
  revalidatePath(validationRulesPath(orgId));
  return ok();
}

/** A rule switched off stays in the list and stops blocking saves. */
export async function setValidationRuleActiveAction(orgId: string, ruleId: string, isActive: boolean): Promise<ActionResult> {
  if (!validArg(booleanArg, isActive)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, ruleId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase
    .from("validation_rules")
    .update({ is_active: isActive === true })
    .eq("organization_id", orgId)
    .eq("id", ruleId)
    .select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(validationRulesPath(orgId));
  return ok();
}

export async function deleteValidationRuleAction(orgId: string, ruleId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, ruleId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("validation_rules").delete().eq("organization_id", orgId).eq("id", ruleId).select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(validationRulesPath(orgId));
  return ok();
}

export type FormRules = { rules: ValidationRule[]; types: RuleFieldTypes };

/**
 * The rules a record form checks before it submits: the active ones the database judges now (the plan key on, every
 * custom field still active), with the type of each custom field they read. Read with the user's session; an empty
 * answer when anything is off or fails (the database still judges the save).
 */
export async function formValidationRulesAction(orgId: string, objectType: FieldObject): Promise<FormRules> {
  const none: FormRules = { rules: [], types: {} };
  if (!validArg(objectArg, objectType)) return none;
  const context = await actionContext(orgId);
  if (!context.ok) return none;
  try {
    if (!(await orgHasFeature(orgId, "validation_rules"))) return none;
    const [rules, definitions] = await Promise.all([listValidationRules(orgId, objectType), listFieldDefinitions(orgId, objectType, { includeInactive: true })]);
    const judged = rules.filter((rule) => ruleJudged(rule, definitions));
    const types: RuleFieldTypes = {};
    for (const rule of judged) {
      for (const part of rule.conditions) {
        const field = definitions.find((item) => item.key === part.field);
        if (field) types[field.key] = field.type;
      }
    }
    return { rules: judged, types };
  } catch {
    return none;
  }
}

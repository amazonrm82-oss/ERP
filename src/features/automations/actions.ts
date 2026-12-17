"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { actionContext } from "@/lib/action-context";
import { INVALID_ARGS, booleanArg, validArg } from "@/lib/action-args";
import { fail, ok, type ActionResult, type FormState } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import type { Json } from "@/lib/database.types";
import { isUuid, paths } from "@/lib/paths";

import { getOrgContext } from "@/features/shell/queries";

import { CALL_WEBHOOK_RULE_LOCKED, fromDbRule, toDbRule } from "./convert";
import { backfillMessage, DORMANT_ASK_PARAM, DORMANT_TRIGGER, parseBackfillAnswer, sumBackfill } from "./dormant-activation";
import { getAutomation, listStoredAutomationTemplates, readLookups } from "./queries";
import { ruleSchema } from "./schema";
import { DEFAULT_MISSING_TEXT, resolveTemplateRule } from "./stored-templates";
import { restoreMessage } from "./versions";
import { granteeWebhookSave, isCallWebhookStep, storedRuleForm } from "./webhook-rule";

const RUN_MESSAGES: Record<string, string> = {
  success: "הבדיקה הסתיימה: כל הפעולות בוצעו.",
  partial: "הבדיקה הסתיימה: חלק מהפעולות נכשלו. הפרטים ביומן.",
  failed: "הבדיקה נכשלה. הפרטים ביומן.",
  skipped: "דולג: האוטומציה כבר רצה 20 פעמים היום על הרשומה הזו.",
  // AUT-10: the test run reached a wait; it continues by itself later
  waiting: "הבדיקה התחילה והגיעה להמתנה. ההמשך ירוץ לבד בזמן שנקבע, והתוצאה תופיע ביומן.",
};

/** RET-01 (64) ג: the rule's page, asking about customers already dormant when a dormant rule was just switched on. */
function rulePage(orgId: string, id: string, askDormant: boolean): string {
  return askDormant ? `${paths.settingsAutomation(orgId, id)}?${DORMANT_ASK_PARAM}=1` : paths.settingsAutomation(orgId, id);
}

// AIX-04: a rule the builder got as a draft from AI is saved switched off (never activated by itself)
async function insertRule(orgId: string, raw: unknown, templateKey: string | null, options: { off?: boolean } = {}): Promise<ActionResult<{ id: string; dormant: boolean }>> {
  const context = await actionContext(orgId);
  if (!context.ok) {
    return context;
  }
  const parsed = ruleSchema.safeParse(raw);
  if (!parsed.success) {
    return fail(parsed.error.issues[0]?.message ?? "יש לבדוק את הפרטים.");
  }
  const lookups = await readLookups(orgId);
  if (lookups.error) {
    return fail(dbErrorMessage(lookups.error));
  }
  const rule = toDbRule(parsed.data, lookups.data);
  if (typeof rule === "string") {
    return fail(rule);
  }
  const { data, error } = await context.supabase
    .from("automations")
    .insert({ organization_id: orgId, template_key: templateKey, ...rule, ...(options.off ? { is_active: false } : {}) })
    .select("id, trigger_type, is_active")
    .single();
  if (error) {
    return fail(dbErrorMessage(error, "לא הצלחנו לשמור את האוטומציה. נסו שוב."));
  }
  revalidatePath(paths.settingsAutomations(orgId));
  return ok({ id: data.id, dormant: data.is_active && data.trigger_type === DORMANT_TRIGGER });
}

/** From the builder: the rule arrives as JSON in the "rule" field. */
export async function createAutomationAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  let raw: unknown;
  try {
    raw = JSON.parse(String(formData.get("rule") ?? ""));
  } catch {
    return fail("לא הצלחנו לקרוא את האוטומציה. רעננו את הדף ונסו שוב.");
  }
  // AIX-04: the builder marks a rule that started as an AI draft; it is saved switched off
  const result = await insertRule(orgId, raw, null, { off: formData.get("ai_draft") === "1" });
  if (!result.ok) {
    return result;
  }
  redirect(rulePage(orgId, result.data!.id, result.data!.dormant));
}

/** Saves changes to an existing rule. Its record type stays (the database does not let it change). */
export async function updateAutomationAction(orgId: string, id: string, _prev: FormState, formData: FormData): Promise<FormState> {
  let raw: unknown;
  try {
    raw = JSON.parse(String(formData.get("rule") ?? ""));
  } catch {
    return fail("לא הצלחנו לקרוא את האוטומציה. רעננו את הדף ונסו שוב.");
  }
  const context = await actionContext(orgId, id);
  if (!context.ok) {
    return context;
  }
  const parsed = ruleSchema.safeParse(raw);
  if (!parsed.success) {
    return fail(parsed.error.issues[0]?.message ?? "יש לבדוק את הפרטים.");
  }
  const lookups = await readLookups(orgId);
  if (lookups.error) {
    return fail(dbErrorMessage(lookups.error));
  }
  const { data: current, error: currentError } = await context.supabase
    .from("automations")
    .select("entity_type, trigger_type, trigger_config, is_active, actions, conditions")
    .eq("organization_id", orgId)
    .eq("id", id)
    .maybeSingle();
  if (currentError) return fail(dbErrorMessage(currentError));
  if (!current) {
    return fail(NOT_FOUND_OR_FORBIDDEN);
  }
  // AUT-14 (724) ג: a stored classification keeps its field (the database judges only a new or changed step; a change of
  // the record type is refused below)
  const stored = Array.isArray(current.actions) ? current.actions : [];
  // AUT-15: a custom field condition the rule already holds is saved again unchanged (as the database judges it)
  const storedConditions = Array.isArray(current.conditions) ? current.conditions : [];
  // AUT-09 review: on a rule that holds a webhook step, someone who is not an owner or an admin may only rename it or take
  // webhook steps out; only that is written (the stored steps themselves, never the form's rebuilt JSON)
  if (!lookups.data.ruleAdmin && stored.some(isCallWebhookStep)) {
    const [summary, orgContext] = await Promise.all([getAutomation(orgId, id), getOrgContext(orgId)]);
    const initial = summary ? fromDbRule(summary, { fields: lookups.data.fields, timeZone: orgContext.org.timeZone }) : null;
    const save = granteeWebhookSave(storedRuleForm(initial), parsed.data, stored);
    if (save.kind === "refused") {
      return fail(CALL_WEBHOOK_RULE_LOCKED);
    }
    const { data: renamed, error: renameError } = await context.supabase
      .from("automations")
      .update(save.kind === "name" ? { name: save.name } : { name: save.name, actions: save.actions as Json })
      .eq("organization_id", orgId)
      .eq("id", id)
      .select("id");
    if (renameError) {
      return fail(dbErrorMessage(renameError, "לא הצלחנו לשמור את האוטומציה. נסו שוב."));
    }
    if (renamed.length === 0) {
      return fail(NOT_FOUND_OR_FORBIDDEN);
    }
    revalidatePath(paths.settingsAutomations(orgId));
    revalidatePath(paths.settingsAutomation(orgId, id));
    redirect(rulePage(orgId, id, false));
  }
  const rule = toDbRule(parsed.data, {
    ...lookups.data,
    storedActions: stored,
    storedConditions,
    storedTrigger: { type: current.trigger_type, config: current.trigger_config },
  });
  if (typeof rule === "string") {
    return fail(rule);
  }
  if (current.entity_type !== rule.entity_type) {
    return fail("אי אפשר לשנות את סוג הרשומה של אוטומציה קיימת. אפשר ליצור אוטומציה חדשה.");
  }
  const { data, error } = await context.supabase
    .from("automations")
    .update({ name: rule.name, trigger_type: rule.trigger_type, trigger_config: rule.trigger_config, conditions: rule.conditions, actions: rule.actions })
    .eq("organization_id", orgId)
    .eq("id", id)
    .select("id");
  if (error) {
    return fail(dbErrorMessage(error, "לא הצלחנו לשמור את האוטומציה. נסו שוב."));
  }
  if (data.length === 0) {
    return fail(NOT_FOUND_OR_FORBIDDEN);
  }
  revalidatePath(paths.settingsAutomations(orgId));
  revalidatePath(paths.settingsAutomation(orgId, id));
  // an active rule changed into a dormant rule starts today: ask about the customers already dormant
  redirect(rulePage(orgId, id, current.is_active && current.trigger_type !== DORMANT_TRIGGER && rule.trigger_type === DORMANT_TRIGGER));
}

export async function createFromTemplateAction(orgId: string, templateKey: string): Promise<ActionResult> {
  // ADM-06: the platform's current version of the template; the person's ordinary save path checks it again
  const template = (await listStoredAutomationTemplates()).find((t) => t.key === templateKey);
  if (!template) {
    return fail(NOT_FOUND);
  }
  const lookups = await readLookups(orgId);
  if (lookups.error) {
    return fail(dbErrorMessage(lookups.error));
  }
  const rule = resolveTemplateRule(template.rule, lookups.data);
  if (!rule) {
    return fail(template.missing ?? DEFAULT_MISSING_TEXT);
  }
  const result = await insertRule(orgId, rule, template.key);
  if (!result.ok) {
    return result;
  }
  redirect(rulePage(orgId, result.data!.id, result.data!.dormant));
}

export async function setAutomationActiveAction(orgId: string, id: string, active: boolean): Promise<ActionResult> {
  if (!validArg(booleanArg, active)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, id);
  if (!context.ok) {
    return context;
  }
  const { data, error } = await context.supabase
    .from("automations")
    .update({ is_active: active === true })
    .eq("organization_id", orgId)
    .eq("id", id)
    .select("id, trigger_type");
  if (error) {
    return fail(dbErrorMessage(error));
  }
  if (data.length === 0) {
    return fail(NOT_FOUND_OR_FORBIDDEN);
  }
  revalidatePath(paths.settingsAutomations(orgId));
  revalidatePath(paths.settingsAutomation(orgId, id));
  if (active === true && data[0].trigger_type === DORMANT_TRIGGER) {
    // RET-01 (64) ג: switched on today; the page asks about the customers already dormant
    redirect(rulePage(orgId, id, true));
  }
  return ok();
}

/**
 * RET-01 (64) ג: the owner's "yes": runs a dormant rule on the customers already dormant when it was switched on. One short
 * server call per click (at most 200 runs and 500 customers examined); "להמשיך" on the screen makes the next one.
 */
export async function runDormantBackfillAction(orgId: string, id: string): Promise<ActionResult<{ more: boolean }>> {
  const context = await actionContext(orgId, id);
  if (!context.ok) {
    return context;
  }
  const { data, error } = await context.supabase.rpc("run_dormant_backfill", { p_org: orgId, p_automation: id });
  if (error) {
    return fail(dbErrorMessage(error, "לא הצלחנו להריץ את הכלל. נסו שוב."));
  }
  const answer = parseBackfillAnswer(data);
  if (!answer) {
    return fail("לא הצלחנו להריץ את הכלל. נסו שוב.");
  }
  revalidatePath(paths.settingsAutomation(orgId, id));
  const total = sumBackfill([answer]);
  return { ok: true, message: backfillMessage(total), data: { more: total.more } };
}

/** AUT-11: goes back to a saved version of the rule (an ordinary save under the person's rights, kept as a new version). */
export async function restoreAutomationVersionAction(orgId: string, id: string, versionNo: number): Promise<ActionResult> {
  if (!Number.isSafeInteger(versionNo) || versionNo < 1) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, id);
  if (!context.ok) {
    return context;
  }
  const { data, error } = await context.supabase.rpc("automation_version_restore", { p_org: orgId, p_automation: id, p_version: versionNo });
  if (error) {
    return fail(dbErrorMessage(error, "לא הצלחנו לחזור לגרסה. נסו שוב."));
  }
  const answer = restoreMessage(data);
  if (!answer.ok) {
    return fail(answer.message);
  }
  revalidatePath(paths.settingsAutomations(orgId));
  revalidatePath(paths.settingsAutomation(orgId, id));
  return { ok: true, message: answer.message };
}

export async function deleteAutomationAction(orgId: string, id: string): Promise<ActionResult> {
  const context = await actionContext(orgId, id);
  if (!context.ok) {
    return context;
  }
  const { data, error } = await context.supabase.from("automations").delete().eq("organization_id", orgId).eq("id", id).select("id");
  if (error) {
    return fail(dbErrorMessage(error));
  }
  if (data.length === 0) {
    return fail(NOT_FOUND_OR_FORBIDDEN);
  }
  revalidatePath(paths.settingsAutomations(orgId));
  redirect(paths.settingsAutomations(orgId));
}

/** Runs the rule now on one record (its conditions are not checked). */
export async function testRunAction(orgId: string, id: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const entityId = String(formData.get("entity_id") ?? "");
  if (!isUuid(entityId)) {
    return fail("יש לבחור רשומה לבדיקה.");
  }
  const context = await actionContext(orgId, id);
  if (!context.ok) {
    return context;
  }
  const { data, error } = await context.supabase.rpc("run_automation_now", { p_automation_id: id, p_entity_id: entityId });
  if (error) {
    return fail(dbErrorMessage(error, "הבדיקה לא הצליחה. נסו שוב."));
  }
  const status = data && typeof data === "object" && !Array.isArray(data) ? String(data.status ?? "") : "";
  revalidatePath(paths.settingsAutomation(orgId, id));
  return { ok: true, message: RUN_MESSAGES[status] ?? "הבדיקה הסתיימה." };
}

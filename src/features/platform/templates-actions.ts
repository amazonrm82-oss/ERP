"use server";

import { revalidatePath, updateTag } from "next/cache";

import { toDbRule } from "@/features/automations/convert";
import { INDUSTRY_KITS_CACHE_TAG } from "@/features/landing/industry-kits-public";
import { ruleSchema } from "@/features/automations/schema";
import { resolveTemplateRule, sampleLookups } from "@/features/automations/stored-templates";
import { fail, formValues, type FormState } from "@/lib/action-result";
import { sessionCheck } from "@/lib/auth";
import type { Json } from "@/lib/database.types";
import { SESSION_EXPIRED } from "@/lib/errors";
import { paths } from "@/lib/paths";
import { createClient } from "@/lib/supabase/server";

import { getPlatformAutomationTemplateVersion } from "./templates-queries";
import {
  parseIdList,
  platformSaveError,
  ROLLOUT_KEY_PATTERN,
  ROLLOUT_PROBLEM_TEXT,
  TEMPLATE_KEY_PATTERN,
  TEMPLATE_PROBLEM_TEXT,
} from "./templates";

// ADM-06: the platform owner saves new versions of templates and sets rollout flags. The database checks the role
// (the platform owner, two-step verification), validates the content by the rules of the tables it lands in, and logs.

const text = (formData: FormData, name: string) => {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim() : "";
};

function readJson(raw: string): { ok: true; value: Json } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(raw) as Json };
  } catch {
    return { ok: false };
  }
}

// the database answers {problem: <part>} when the content breaks a rule (nothing saved)
function refusedPart(data: unknown): string | null {
  const answer = data as { problem?: unknown } | null;
  return typeof answer?.problem === "string" ? (TEMPLATE_PROBLEM_TEXT[answer.problem] ?? TEMPLATE_PROBLEM_TEXT.body) : null;
}

function savedText(data: unknown): string {
  const answer = data as { version?: number; changed?: boolean } | null;
  if (answer?.changed === false) return `אין שינוי מגרסה ${answer.version ?? ""}. לא נשמרה גרסה חדשה.`;
  // ADM-06 (616) ב: a saved version is a draft until it is published
  return `נשמרה טיוטה, גרסה ${answer?.version ?? ""}. היא תגיע לעסקים רק אחרי "פרסום".`;
}

/** A new version of an industry template or kit (a new key when it does not exist yet). */
export async function saveIndustryTemplateAction(_prev: FormState, formData: FormData): Promise<FormState> {
  if (!(await sessionCheck()).ok) return fail(SESSION_EXPIRED);
  const values = formValues(formData);
  const key = text(formData, "key");
  if (!TEMPLATE_KEY_PATTERN.test(key)) return fail(TEMPLATE_PROBLEM_TEXT.key, { values });
  const kind = text(formData, "kind");
  if (kind !== "template" && kind !== "kit") return fail("יש לבחור סוג.", { values });
  const body = readJson(text(formData, "body"));
  if (!body.ok) return fail("תוכן התבנית אינו JSON תקין.", { values });
  let products: Json | null = null;
  if (kind === "template") {
    const parsed = readJson(text(formData, "products") || "[]");
    if (!parsed.ok) return fail("רשימת המוצרים אינה JSON תקין.", { values });
    products = parsed.value;
  }
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_save_industry_template", {
    p_key: key,
    p_kind: kind,
    p_body: body.value,
    p_products: products,
    p_note: text(formData, "note") || null,
  });
  if (error) return fail(platformSaveError(error, TEMPLATE_PROBLEM_TEXT), { values });
  const refused = refusedPart(data);
  if (refused) return fail(refused, { values });
  revalidatePath(paths.adminTemplates);
  revalidatePath(paths.adminIndustryTemplate(key));
  return { ok: true, message: savedText(data) };
}

/** An earlier version of an industry template again, as a new version (checked by today's rules). */
export async function restoreIndustryTemplateAction(_prev: FormState, formData: FormData): Promise<FormState> {
  if (!(await sessionCheck()).ok) return fail(SESSION_EXPIRED);
  const key = text(formData, "key");
  const version = Number(text(formData, "version"));
  if (!TEMPLATE_KEY_PATTERN.test(key) || !Number.isInteger(version) || version < 1) return fail(SESSION_EXPIRED);
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_restore_industry_template", { p_key: key, p_version: version });
  if (error) return fail(platformSaveError(error, TEMPLATE_PROBLEM_TEXT));
  const refused = refusedPart(data);
  if (refused) return fail(refused);
  revalidatePath(paths.adminTemplates);
  revalidatePath(paths.adminIndustryTemplate(key));
  return { ok: true, message: savedText(data) };
}

type AutomationInput = { key: string; title: string; description: string; missing: string | null; rule: Json; note: string | null };

/**
 * The rule is checked by the builder's own rules (its schema and the conversion to what the engine reads) for a sample
 * business in which every placeholder can be filled; the database then checks the converted rule by the engine's rules.
 */
async function saveAutomationTemplate(input: AutomationInput): Promise<{ ok: true; data: unknown } | { ok: false; message: string }> {
  if (typeof input.rule !== "object" || input.rule === null || Array.isArray(input.rule)) {
    return { ok: false, message: TEMPLATE_PROBLEM_TEXT.rule };
  }
  const rule = input.rule as Record<string, unknown>;
  const lookups = sampleLookups(rule);
  const resolved = resolveTemplateRule(rule, lookups);
  if (!resolved) return { ok: false, message: TEMPLATE_PROBLEM_TEXT.rule };
  const parsed = ruleSchema.safeParse(resolved);
  if (!parsed.success) return { ok: false, message: `הכלל אינו עובר את בדיקות הבונה: ${parsed.error.issues[0]?.message ?? ""}` };
  const dbRule = toDbRule(parsed.data, lookups);
  if (typeof dbRule === "string") return { ok: false, message: `הכלל אינו עובר את בדיקות הבונה: ${dbRule}` };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_save_automation_template", {
    p_key: input.key,
    p_title: input.title,
    p_description: input.description,
    p_missing: input.missing,
    p_rule: input.rule,
    p_db_rule: dbRule as unknown as Json,
    p_note: input.note,
  });
  if (error) return { ok: false, message: platformSaveError(error, TEMPLATE_PROBLEM_TEXT) };
  const refused = refusedPart(data);
  if (refused) return { ok: false, message: refused };
  return { ok: true, data };
}

/** A new version of an automation template (a new key when it does not exist yet). */
export async function saveAutomationTemplateAction(_prev: FormState, formData: FormData): Promise<FormState> {
  if (!(await sessionCheck()).ok) return fail(SESSION_EXPIRED);
  const values = formValues(formData);
  const key = text(formData, "key");
  if (!TEMPLATE_KEY_PATTERN.test(key)) return fail(TEMPLATE_PROBLEM_TEXT.key, { values });
  const rule = readJson(text(formData, "rule"));
  if (!rule.ok) return fail("הכלל אינו JSON תקין.", { values });
  const saved = await saveAutomationTemplate({
    key,
    title: text(formData, "title"),
    description: text(formData, "description"),
    missing: text(formData, "missing") || null,
    rule: rule.value,
    note: text(formData, "note") || null,
  });
  if (!saved.ok) return fail(saved.message, { values });
  revalidatePath(paths.adminTemplates);
  revalidatePath(paths.adminAutomationTemplate(key));
  return { ok: true, message: savedText(saved.data) };
}

/** An earlier version of an automation template again, as a new version (checked by today's rules). */
export async function restoreAutomationTemplateAction(_prev: FormState, formData: FormData): Promise<FormState> {
  if (!(await sessionCheck()).ok) return fail(SESSION_EXPIRED);
  const key = text(formData, "key");
  const version = Number(text(formData, "version"));
  if (!TEMPLATE_KEY_PATTERN.test(key) || !Number.isInteger(version) || version < 1) return fail(SESSION_EXPIRED);
  const old = await getPlatformAutomationTemplateVersion(key, version);
  if (!old) return fail("הגרסה לא נמצאה.");
  const saved = await saveAutomationTemplate({
    key,
    title: old.title,
    description: old.description,
    missing: old.missing,
    rule: old.rule as Json,
    note: `שחזור גרסה ${version}`,
  });
  if (!saved.ok) return fail(saved.message);
  revalidatePath(paths.adminTemplates);
  revalidatePath(paths.adminAutomationTemplate(key));
  return { ok: true, message: savedText(saved.data) };
}

/** ADM-06: adds or changes a rollout flag. */
export async function setRolloutFlagAction(_prev: FormState, formData: FormData): Promise<FormState> {
  if (!(await sessionCheck()).ok) return fail(SESSION_EXPIRED);
  const values = formValues(formData);
  const key = text(formData, "key");
  if (!ROLLOUT_KEY_PATTERN.test(key)) return fail(ROLLOUT_PROBLEM_TEXT.key, { values });
  const percent = Number(text(formData, "percent") || "0");
  if (!Number.isInteger(percent) || percent < 0 || percent > 100) return fail(ROLLOUT_PROBLEM_TEXT.percent, { values });
  const allow = parseIdList(text(formData, "allow"));
  const deny = parseIdList(text(formData, "deny"));
  if (allow.bad || deny.bad) return fail("ברשימות יש טקסט שאינו מזהה עסק.", { values });
  const supabase = await createClient();
  const { error } = await supabase.rpc("platform_set_rollout_flag", {
    p_key: key,
    p_description: text(formData, "description"),
    p_percent: percent,
    p_enabled: formData.get("enabled") === "on",
    p_allow: allow.ids,
    p_deny: deny.ids,
  });
  if (error) return fail(platformSaveError(error, ROLLOUT_PROBLEM_TEXT), { values });
  revalidatePath(paths.adminRollout);
  return { ok: true, message: "הדגל נשמר. עסק שנכנס באחוז נשאר בפנים כשמגדילים את האחוז." };
}

function keyAndVersion(formData: FormData): { key: string; version: number } | null {
  const key = text(formData, "key");
  const version = Number(text(formData, "version"));
  return TEMPLATE_KEY_PATTERN.test(key) && Number.isInteger(version) && version >= 1 ? { key, version } : null;
}

function publishedText(data: unknown): string {
  const answer = data as { version?: number; published?: boolean } | null;
  if (answer?.published === false) return `גרסה ${answer.version ?? ""} כבר מפורסמת.`;
  return `גרסה ${answer?.version ?? ""} פורסמה. עסקים שיחילו את התבנית מעכשיו יקבלו אותה; מה שכבר נוסף אצל עסקים לא משתנה.`;
}

/** ADM-06 (616) ב: a draft of an industry template becomes the version businesses get. */
export async function publishIndustryTemplateAction(_prev: FormState, formData: FormData): Promise<FormState> {
  if (!(await sessionCheck()).ok) return fail(SESSION_EXPIRED);
  const target = keyAndVersion(formData);
  if (!target) return fail(SESSION_EXPIRED);
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_publish_industry_template", { p_key: target.key, p_version: target.version });
  if (error) return fail(platformSaveError(error, TEMPLATE_PROBLEM_TEXT));
  // (618) ב: the industry pages show the published kits
  updateTag(INDUSTRY_KITS_CACHE_TAG);
  revalidatePath(paths.adminTemplates);
  revalidatePath(paths.adminIndustryTemplate(target.key));
  return { ok: true, message: publishedText(data) };
}

/** ADM-06 (616) ב: a draft of an automation template becomes the version businesses get. */
export async function publishAutomationTemplateAction(_prev: FormState, formData: FormData): Promise<FormState> {
  if (!(await sessionCheck()).ok) return fail(SESSION_EXPIRED);
  const target = keyAndVersion(formData);
  if (!target) return fail(SESSION_EXPIRED);
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_publish_automation_template", { p_key: target.key, p_version: target.version });
  if (error) return fail(platformSaveError(error, TEMPLATE_PROBLEM_TEXT));
  revalidatePath(paths.adminTemplates);
  revalidatePath(paths.adminAutomationTemplate(target.key));
  return { ok: true, message: publishedText(data) };
}

const hiddenText = (hidden: boolean) =>
  hidden ? "התבנית הוסתרה: היא לא מוצעת יותר, ועסקים שכבר השתמשו בה שומרים את מה שקיבלו." : "התבנית מוצעת שוב לעסקים.";

/** ADM-06 (617) ב: hides an industry template from new businesses, or offers it again ("hidden" = "1" or "0"). */
export async function setIndustryTemplateHiddenAction(_prev: FormState, formData: FormData): Promise<FormState> {
  if (!(await sessionCheck()).ok) return fail(SESSION_EXPIRED);
  const key = text(formData, "key");
  if (!TEMPLATE_KEY_PATTERN.test(key)) return fail(SESSION_EXPIRED);
  const hidden = text(formData, "hidden") === "1";
  const supabase = await createClient();
  const { error } = await supabase.rpc("platform_set_industry_template_hidden", { p_key: key, p_hidden: hidden });
  if (error) return fail(platformSaveError(error, TEMPLATE_PROBLEM_TEXT));
  updateTag(INDUSTRY_KITS_CACHE_TAG);
  revalidatePath(paths.adminTemplates);
  revalidatePath(paths.adminIndustryTemplate(key));
  return { ok: true, message: hiddenText(hidden) };
}

/** ADM-06 (617) ב: hides an automation template from new rules, or offers it again. */
export async function setAutomationTemplateHiddenAction(_prev: FormState, formData: FormData): Promise<FormState> {
  if (!(await sessionCheck()).ok) return fail(SESSION_EXPIRED);
  const key = text(formData, "key");
  if (!TEMPLATE_KEY_PATTERN.test(key)) return fail(SESSION_EXPIRED);
  const hidden = text(formData, "hidden") === "1";
  const supabase = await createClient();
  const { error } = await supabase.rpc("platform_set_automation_template_hidden", { p_key: key, p_hidden: hidden });
  if (error) return fail(platformSaveError(error, TEMPLATE_PROBLEM_TEXT));
  revalidatePath(paths.adminTemplates);
  revalidatePath(paths.adminAutomationTemplate(key));
  return { ok: true, message: hiddenText(hidden) };
}

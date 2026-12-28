"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { saveTerms } from "@/features/terminology/save";
import { actionContext } from "@/lib/action-context";
import { INVALID_ARGS, booleanArg, validArg } from "@/lib/action-args";
import { fail, formValues, ok, FORM_INVALID, type ActionResult, type FormState } from "@/lib/action-result";
import { isCalendarDate } from "@/lib/calendar-date";
import type { Json } from "@/lib/database.types";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { TIME_ZONE } from "@/lib/app";
import { parseMoneyToAgorot, zonedIso } from "@/lib/format";
import { isUuid, paths } from "@/lib/paths";
import { saveOrder } from "@/lib/reorder";

import {
  PROJECT_DESCRIPTION_MAX,
  PROJECT_NAME_MAX,
  STAGE_NAME_MAX,
  TEMPLATE_NAME_MAX,
  parseTemplateTasksText,
  readTemplateTasks,
  type TemplateTask,
} from "./model";
import { projectPath, projectSettingsPath, projectsPath } from "./paths";

// PRJ-01..PRJ-03: every write runs with the person's own session; RLS and the database's guards decide (0 rows, 42501,
// feature:projects, project:*). These actions only read the form and name the refusal in Hebrew.

const uuid = z.string().uuid();
const NAME_TAKEN = "כבר יש שם כזה ברשימה. בחרו שם אחר.";
// owner (933) ב: until 20261006021744 is pasted, a stage name is unique in the whole business, so a template's board can
// clash with another board's name
const STAGE_NAME_TAKEN = "שם השלב כבר בשימוש בעסק. בחרו שם אחר.";

function text(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

function hasControl(value: string): boolean {
  return [...value].some((ch) => {
    const code = ch.charCodeAt(0);
    return code < 32 || code === 127;
  });
}

function optionalId(formData: FormData, key: string): string | null | undefined {
  const value = text(formData, key);
  if (value === "") return null;
  return uuid.safeParse(value).success ? value : undefined;
}

function revalidateProjects(orgId: string, projectId?: string) {
  revalidatePath(projectsPath(orgId));
  if (projectId) revalidatePath(projectPath(orgId, projectId));
}

/** PRJ-01: a new project by hand, from a won deal or on its own, optionally from a template. */
export async function createProjectAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const fieldErrors: Record<string, string> = {};
  const name = text(formData, "name");
  if (name.length > PROJECT_NAME_MAX || hasControl(name)) fieldErrors.name = `השם ארוך מדי (עד ${PROJECT_NAME_MAX} תווים).`;
  const dealId = optionalId(formData, "deal_id");
  const templateId = optionalId(formData, "template_id");
  if (dealId === undefined) fieldErrors.deal_id = "העסקה שנבחרה אינה ברשימה.";
  if (templateId === undefined) fieldErrors.template_id = "התבנית שנבחרה אינה ברשימה.";
  if (name === "" && !dealId) fieldErrors.name = "כתבו שם לפרויקט, או בחרו עסקה.";
  const start = text(formData, "start_date");
  if (start !== "" && !isCalendarDate(start)) fieldErrors.start_date = "תאריך לא תקין.";
  if (Object.keys(fieldErrors).length > 0) return fail(FORM_INVALID, { fieldErrors, values: formValues(formData) });
  const { data, error } = await context.supabase.rpc("project_create", {
    p_org: orgId,
    p_name: name === "" ? null : name,
    p_deal: dealId ?? null,
    p_template: templateId ?? null,
    p_start: start === "" ? null : start,
  });
  if (error || !data) {
    return fail(error?.code === "42501" ? NOT_FOUND_OR_FORBIDDEN : dbErrorMessage(error, "לא הצלחנו לפתוח את הפרויקט. נסו שוב."), { values: formValues(formData) });
  }
  revalidateProjects(orgId);
  redirect(projectPath(orgId, data));
}

/** PRJ-03: moves a project to another stage (board and card). */
export async function moveProjectAction(orgId: string, projectId: string, stageId: unknown): Promise<ActionResult> {
  if (!validArg(uuid, stageId)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, projectId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("projects").update({ stage_id: stageId }).eq("organization_id", orgId).eq("id", projectId).select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו להעביר את הפרויקט. נסו שוב."));
  if (!data || data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidateProjects(orgId, projectId);
  return ok();
}

/** PRJ-02: the project's details on its card. */
export async function updateProjectAction(orgId: string, projectId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, projectId);
  if (!context.ok) return context;
  const fieldErrors: Record<string, string> = {};
  const name = text(formData, "name");
  if (name === "" || name.length > PROJECT_NAME_MAX || hasControl(name)) fieldErrors.name = `כתבו שם עד ${PROJECT_NAME_MAX} תווים.`;
  const description = text(formData, "description");
  if (description.length > PROJECT_DESCRIPTION_MAX) fieldErrors.description = `התיאור ארוך מדי (עד ${PROJECT_DESCRIPTION_MAX} תווים).`;
  const start = text(formData, "start_date");
  if (!isCalendarDate(start)) fieldErrors.start_date = "תאריך לא תקין.";
  const due = text(formData, "due_date");
  if (due !== "" && !isCalendarDate(due)) fieldErrors.due_date = "תאריך לא תקין.";
  else if (due !== "" && isCalendarDate(start) && due < start) fieldErrors.due_date = "תאריך היעד לפני תאריך ההתחלה.";
  const ownerId = optionalId(formData, "owner_id");
  if (ownerId === undefined) fieldErrors.owner_id = "האחראי שנבחר אינו ברשימה.";
  if (Object.keys(fieldErrors).length > 0) return fail(FORM_INVALID, { fieldErrors, values: formValues(formData) });
  const { data, error } = await context.supabase
    .from("projects")
    .update({ name, description: description === "" ? null : description, start_date: start, due_date: due === "" ? null : due, owner_id: ownerId ?? null })
    .eq("organization_id", orgId)
    .eq("id", projectId)
    .select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לשמור. נסו שוב."), { values: formValues(formData) });
  if (!data || data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidateProjects(orgId, projectId);
  return { ok: true, message: "הפרויקט נשמר." };
}

/** Removes a project (managers of its team and admins; its tasks stay, without the project). */
export async function deleteProjectAction(orgId: string, projectId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, projectId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("projects").delete().eq("organization_id", orgId).eq("id", projectId).select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו למחוק. נסו שוב."));
  if (!data || data.length === 0) return fail("רק מנהלים ומנהלי מערכת יכולים למחוק פרויקט.");
  revalidateProjects(orgId);
  redirect(projectsPath(orgId));
}

/** A task added to the project from its card (the person's own task insert; the database checks the project). */
export async function addProjectTaskAction(orgId: string, projectId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, projectId);
  if (!context.ok) return context;
  const title = text(formData, "title");
  if (title === "" || title.length > 200 || hasControl(title)) return fail(FORM_INVALID, { fieldErrors: { title: "כתבו שם למשימה (עד 200 תווים)." }, values: formValues(formData) });
  const project = await context.supabase.from("projects").select("deal_id, contact_id, company_id, team_id").eq("organization_id", orgId).eq("id", projectId).maybeSingle();
  if (project.error || !project.data) return fail(NOT_FOUND_OR_FORBIDDEN);
  const due = text(formData, "due_date");
  if (due !== "" && !isCalendarDate(due)) return fail(FORM_INVALID, { fieldErrors: { due_date: "תאריך לא תקין." }, values: formValues(formData) });
  // the task is owned (review M2): the person picked, else the writer; a team task with no owner is TASK-07's other path
  const ownerId = text(formData, "owner_id") || context.user.id;
  if (!isUuid(ownerId)) return fail(FORM_INVALID, { fieldErrors: { owner_id: "בחרו אחראי." }, values: formValues(formData) });
  const zone = await context.supabase.from("organizations").select("timezone").eq("id", orgId).maybeSingle();
  if (zone.error) return fail(dbErrorMessage(zone.error));
  const { error } = await context.supabase.from("tasks").insert({
    organization_id: orgId,
    title,
    owner_id: ownerId,
    project_id: projectId,
    deal_id: project.data.deal_id,
    contact_id: project.data.contact_id,
    company_id: project.data.company_id,
    team_id: project.data.team_id,
    due_at: due === "" ? null : zonedIso(due, "09:00", zone.data?.timezone ?? TIME_ZONE),
  });
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו להוסיף את המשימה. נסו שוב."), { values: formValues(formData) });
  revalidateProjects(orgId, projectId);
  return { ok: true, message: "המשימה נוספה." };
}

// ----------------------------------------------------------------------------
// Settings (owners and admins): the module switch, the stages, the templates
// ----------------------------------------------------------------------------

export async function setProjectsModuleAction(orgId: string, on: unknown): Promise<ActionResult> {
  if (!validArg(booleanArg, on)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const supabase = context.supabase;
  const result = await saveTerms<{ projects_enabled: boolean }>(
    {
      update: (org, v) => supabase.from("org_modules").update(v).eq("organization_id", org).select("id"),
      insert: (org, v) => supabase.from("org_modules").insert({ organization_id: org, ...v }).select("id"),
    },
    orgId,
    { projects_enabled: on },
  );
  if (!result.ok) return fail(result.error?.code === "42501" ? "רק בעלים ומנהלי מערכת יכולים להפעיל ולכבות מודולים." : dbErrorMessage(result.error));
  revalidatePath(paths.org(orgId), "layout");
  return ok();
}

function stageValues(formData: FormData): { ok: true; values: { name: string; kind: string; color: string | null } } | { ok: false; fieldErrors: Record<string, string> } {
  const name = text(formData, "name");
  const kind = text(formData, "kind") === "done" ? "done" : "open";
  const color = text(formData, "color");
  if (name === "" || name.length > STAGE_NAME_MAX || hasControl(name)) return { ok: false, fieldErrors: { name: `כתבו שם עד ${STAGE_NAME_MAX} תווים.` } };
  if (color !== "" && !["accent", "success", "warning", "danger", "neutral"].includes(color)) return { ok: false, fieldErrors: { color: "הצבע אינו ברשימה." } };
  return { ok: true, values: { name, kind, color: color === "" ? null : color } };
}

export async function addStageAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const read = stageValues(formData);
  if (!read.ok) return fail(FORM_INVALID, { fieldErrors: read.fieldErrors, values: formValues(formData) });
  // owner (933) ב: the board the stage joins (a template's own, or the business-wide one when empty)
  const templateId = optionalId(formData, "template_id");
  if (templateId === undefined) return fail(INVALID_ARGS);
  let lastQuery = context.supabase.from("project_stages").select("position").eq("organization_id", orgId);
  lastQuery = templateId ? lastQuery.eq("template_id", templateId) : lastQuery.is("template_id", null);
  const last = await lastQuery.order("position", { ascending: false }).limit(1);
  if (last.error) return fail(dbErrorMessage(last.error), { values: formValues(formData) });
  const position = (last.data?.[0]?.position ?? -1) + 1;
  const { error } = await context.supabase.from("project_stages").insert({ organization_id: orgId, position, template_id: templateId, ...read.values });
  if (error) return fail(error.code === "23505" ? STAGE_NAME_TAKEN : dbErrorMessage(error, "לא הצלחנו להוסיף את השלב."), { values: formValues(formData) });
  revalidatePath(projectSettingsPath(orgId));
  revalidateProjects(orgId);
  return ok();
}

export async function updateStageAction(orgId: string, stageId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, stageId);
  if (!context.ok) return context;
  const read = stageValues(formData);
  if (!read.ok) return fail(FORM_INVALID, { fieldErrors: read.fieldErrors, values: formValues(formData) });
  const { data, error } = await context.supabase.from("project_stages").update(read.values).eq("organization_id", orgId).eq("id", stageId).select("id");
  if (error) return fail(error.code === "23505" ? STAGE_NAME_TAKEN : dbErrorMessage(error, "לא הצלחנו לשמור את השלב."), { values: formValues(formData) });
  if (!data || data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(projectSettingsPath(orgId));
  revalidateProjects(orgId);
  return { ok: true, message: "השלב נשמר." };
}

export async function moveStageAction(orgId: string, stageId: string, direction: unknown): Promise<ActionResult> {
  if (direction !== "up" && direction !== "down") return fail(INVALID_ARGS);
  const context = await actionContext(orgId, stageId);
  if (!context.ok) return context;
  // owner (933) ב: the order within the stage's own board
  const own = await context.supabase.from("project_stages").select("template_id").eq("organization_id", orgId).eq("id", stageId).maybeSingle();
  if (own.error) return fail(dbErrorMessage(own.error));
  if (!own.data) return fail(NOT_FOUND_OR_FORBIDDEN);
  let board = context.supabase.from("project_stages").select("id, position").eq("organization_id", orgId);
  board = own.data.template_id ? board.eq("template_id", own.data.template_id) : board.is("template_id", null);
  const rows = await board.order("position").order("name");
  if (rows.error || !rows.data) return fail(dbErrorMessage(rows.error));
  const ids = rows.data.map((row) => row.id);
  const index = ids.indexOf(stageId);
  const target = direction === "up" ? index - 1 : index + 1;
  if (index < 0 || target < 0 || target >= ids.length) return ok();
  [ids[index], ids[target]] = [ids[target], ids[index]];
  // one call, all or nothing (review L1, FXD-07)
  const message = await saveOrder(context.supabase, "project_stages", orgId, ids);
  if (message) return fail(message);
  revalidatePath(projectSettingsPath(orgId));
  revalidateProjects(orgId);
  return ok();
}

export async function deleteStageAction(orgId: string, stageId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, stageId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("project_stages").delete().eq("organization_id", orgId).eq("id", stageId).select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו למחוק את השלב."));
  if (!data || data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(projectSettingsPath(orgId));
  return ok();
}

/** Owner (933) ב: gives a template stages of its own, copied from the business-wide board (one call, the database decides). */
export async function initTemplateStagesAction(orgId: string, templateId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, templateId);
  if (!context.ok) return context;
  const { error } = await context.supabase.rpc("project_template_stages_init", { p_org: orgId, p_template: templateId });
  if (error) {
    if (error.code === "42501") return fail("רק בעלים ומנהלי מערכת יכולים לשנות את השלבים.");
    // before 20261006021744 is pasted, a stage name is unique in the whole business, so copying the board clashes (two clicks
    // at once answer project_template:has_stages: the database takes a lock per template)
    if (error.code === "23505") return fail("שם השלב כבר בשימוש בעסק, ולכן אי אפשר עדיין להעתיק את השלבים לתבנית. פנו לתמיכה.");
    return fail(dbErrorMessage(error, "לא הצלחנו ליצור את השלבים."));
  }
  revalidatePath(projectSettingsPath(orgId));
  revalidateProjects(orgId);
  return ok();
}

type TemplateValues = {
  name: string;
  description: string | null;
  stage_id: string | null;
  due_days: number | null;
  tasks: Json;
  auto_on_won: boolean;
  auto_pipeline_id: string | null;
};

function templateValues(formData: FormData, keptOwners: TemplateTask[]): { ok: true; values: TemplateValues } | { ok: false; fieldErrors: Record<string, string> } {
  const fieldErrors: Record<string, string> = {};
  const name = text(formData, "name");
  if (name === "" || name.length > TEMPLATE_NAME_MAX || hasControl(name)) fieldErrors.name = `כתבו שם עד ${TEMPLATE_NAME_MAX} תווים.`;
  const description = text(formData, "description");
  if (description.length > 1000) fieldErrors.description = "התיאור ארוך מדי (עד 1,000 תווים).";
  const stageId = optionalId(formData, "stage_id");
  if (stageId === undefined) fieldErrors.stage_id = "השלב שנבחר אינו ברשימה.";
  const pipelineId = optionalId(formData, "auto_pipeline_id");
  if (pipelineId === undefined) fieldErrors.auto_pipeline_id = "תהליך המכירה שנבחר אינו ברשימה.";
  const dueText = text(formData, "due_days");
  const dueDays = dueText === "" ? null : Number(dueText);
  if (dueDays !== null && (!Number.isInteger(dueDays) || dueDays < 0 || dueDays > 730)) fieldErrors.due_days = "מספר ימים בין 0 ל-730.";
  const tasks = parseTemplateTasksText(text(formData, "tasks"));
  if (!tasks.ok) fieldErrors.tasks = tasks.message;
  if (Object.keys(fieldErrors).length > 0 || !tasks.ok) return { ok: false, fieldErrors };
  // a task the template gave a named owner keeps that owner while its line is unchanged
  const merged = tasks.tasks.map((task) => {
    const kept = keptOwners.find((old) => old.title === task.title && old.days === task.days && old.type === task.type);
    return kept ? { ...task, owner: kept.owner } : task;
  });
  return {
    ok: true,
    values: {
      name,
      description: description === "" ? null : description,
      stage_id: stageId ?? null,
      due_days: dueDays,
      tasks: merged as unknown as Json,
      auto_on_won: formData.get("auto_on_won") === "on",
      auto_pipeline_id: pipelineId ?? null,
    },
  };
}

export async function addTemplateAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const read = templateValues(formData, []);
  if (!read.ok) return fail(FORM_INVALID, { fieldErrors: read.fieldErrors, values: formValues(formData) });
  const { error } = await context.supabase.from("project_templates").insert({ organization_id: orgId, ...read.values });
  if (error) return fail(error.code === "23505" ? NAME_TAKEN : dbErrorMessage(error, "לא הצלחנו להוסיף את התבנית."), { values: formValues(formData) });
  revalidatePath(projectSettingsPath(orgId));
  return ok();
}

export async function updateTemplateAction(orgId: string, templateId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, templateId);
  if (!context.ok) return context;
  const current = await context.supabase.from("project_templates").select("tasks").eq("organization_id", orgId).eq("id", templateId).maybeSingle();
  if (current.error || !current.data) return fail(NOT_FOUND_OR_FORBIDDEN);
  const read = templateValues(formData, readTemplateTasks(current.data.tasks));
  if (!read.ok) return fail(FORM_INVALID, { fieldErrors: read.fieldErrors, values: formValues(formData) });
  const { data, error } = await context.supabase.from("project_templates").update(read.values).eq("organization_id", orgId).eq("id", templateId).select("id");
  if (error) return fail(error.code === "23505" ? NAME_TAKEN : dbErrorMessage(error, "לא הצלחנו לשמור את התבנית."), { values: formValues(formData) });
  if (!data || data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(projectSettingsPath(orgId));
  return { ok: true, message: "התבנית נשמרה." };
}

export async function setTemplateActiveAction(orgId: string, templateId: string, active: unknown): Promise<ActionResult> {
  if (!validArg(booleanArg, active)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, templateId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("project_templates").update({ is_active: active }).eq("organization_id", orgId).eq("id", templateId).select("id");
  if (error) return fail(dbErrorMessage(error));
  if (!data || data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(projectSettingsPath(orgId));
  return ok();
}

export async function deleteTemplateAction(orgId: string, templateId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, templateId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("project_templates").delete().eq("organization_id", orgId).eq("id", templateId).select("id");
  if (error) return fail(dbErrorMessage(error));
  if (!data || data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(projectSettingsPath(orgId));
  return ok();
}

const BUDGET_HOURS_MAX = 100000;

/**
 * PRJ-06: the project's budget (hours, money before VAT) and its price for an hour. Written with the person's own session
 * under the projects rules; an empty field clears the value.
 */
export async function updateProjectBudgetAction(orgId: string, projectId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, projectId);
  if (!context.ok) return context;
  const fieldErrors: Record<string, string> = {};
  const hoursText = text(formData, "budget_hours").replace(/,/g, "");
  let budgetHours: number | null = null;
  if (hoursText !== "") {
    if (!/^\d+(\.\d{1,2})?$/.test(hoursText) || Number(hoursText) <= 0 || Number(hoursText) > BUDGET_HOURS_MAX) fieldErrors.budget_hours = "כתבו מספר שעות, למשל 40 או 12.5.";
    else budgetHours = Number(hoursText);
  }
  const money = (key: string, max: number): number | null => {
    const raw = text(formData, key);
    if (raw === "") return null;
    const agorot = parseMoneyToAgorot(raw);
    if (agorot === null || agorot <= 0 || agorot > max) {
      fieldErrors[key] = "כתבו סכום בשקלים, למשל 2500.";
      return null;
    }
    return agorot;
  };
  const budgetAgorot = money("budget_amount", 1_000_000_000_000);
  const rateAgorot = money("hourly_rate", 100_000_000);
  if (Object.keys(fieldErrors).length > 0) return fail(FORM_INVALID, { fieldErrors, values: formValues(formData) });
  const { data, error } = await context.supabase
    .from("projects")
    .update({ budget_hours: budgetHours, budget_agorot: budgetAgorot, hourly_rate_agorot: rateAgorot })
    .eq("organization_id", orgId)
    .eq("id", projectId)
    .select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לשמור. נסו שוב."), { values: formValues(formData) });
  if (!data || data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidateProjects(orgId, projectId);
  return { ok: true, message: "התקציב נשמר." };
}

// ----------------------------------------------------------------------------
// PRJ-05 (owner (1019) ב): an employee's hourly rate from a day on (owners and admins; RLS and the database decide)
// ----------------------------------------------------------------------------

/** Saves an employee's rate from a day on; the same day again replaces that day's rate. */
export async function saveMemberHourlyRateAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const values = formValues(formData);
  const userId = String(formData.get("user_id") ?? "");
  if (!isUuid(userId)) return fail(FORM_INVALID, { fieldErrors: { user_id: "בחרו עובד מהרשימה." }, values });
  const rate = parseMoneyToAgorot(String(formData.get("rate") ?? "").trim());
  if (rate === null || rate <= 0 || rate > 100000000) return fail(FORM_INVALID, { fieldErrors: { rate: "כתבו תעריף לשעה בשקלים, למשל 250." }, values });
  const day = String(formData.get("effective_from") ?? "").trim();
  if (!isCalendarDate(day)) return fail(FORM_INVALID, { fieldErrors: { effective_from: "בחרו תאריך." }, values });
  const changed = await context.supabase
    .from("member_hourly_rates")
    .update({ rate_agorot: rate })
    .eq("organization_id", orgId)
    .eq("user_id", userId)
    .eq("effective_from", day)
    .select("id");
  if (changed.error) return fail(dbErrorMessage(changed.error, "לא הצלחנו לשמור את התעריף."), { values });
  if (!changed.data || changed.data.length === 0) {
    const { error } = await context.supabase
      .from("member_hourly_rates")
      .insert({ organization_id: orgId, user_id: userId, rate_agorot: rate, effective_from: day });
    if (error) return fail(error.code === "42501" ? NOT_FOUND_OR_FORBIDDEN : dbErrorMessage(error, "לא הצלחנו לשמור את התעריף."), { values });
  }
  revalidatePath(projectSettingsPath(orgId));
  return { ok: true, message: "התעריף נשמר." };
}

/** Removes one dated rate of an employee (hours of those days then take the earlier rate, else the project's). */
export async function deleteMemberHourlyRateAction(orgId: string, rateId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, rateId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("member_hourly_rates").delete().eq("organization_id", orgId).eq("id", rateId).select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו להסיר את התעריף."));
  if (!data || data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(projectSettingsPath(orgId));
  return ok();
}

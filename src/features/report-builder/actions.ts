"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { actionContext } from "@/lib/action-context";
import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { fail, ok, type ActionResult, type FormState } from "@/lib/action-result";
import type { Json } from "@/lib/database.types";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { isUuid } from "@/lib/paths";

import { SHARE_ROLES } from "./catalog";
import { specErrorMessage } from "./queries";
import { customReportPath, customReportsPath, dashboardPath, dashboardsPath } from "./paths";
import { parseSpec } from "./spec";

const SAVE_FAILED = "לא הצלחנו לשמור. נסו שוב.";

const nameSchema = z.string().trim().min(1, "כתבו שם.").max(80, "השם ארוך מדי (עד 80 תווים).");
const rolesOf = (formData: FormData) =>
  [...new Set(formData.getAll("shared_roles").filter((v): v is string => typeof v === "string" && (SHARE_ROLES as readonly string[]).includes(v)))];

// the database's own refusals of a spec (22023) carry the report builder's hints; anything else goes the usual way
function saveError(error: { code?: string | null; hint?: string | null; message?: string }): string {
  if (error.code === "22023" && (error.hint ?? "").startsWith("report_builder:")) return specErrorMessage(error);
  if (error.code === "23505") return "כבר יש דוח או דשבורד בשם הזה. בחרו שם אחר.";
  return dbErrorMessage(error, SAVE_FAILED);
}

/** RPT-04: saves the builder's report (new, or an existing one), with the user's session (owners and admins; RLS decides). */
export async function saveCustomReportAction(orgId: string, reportId: string | null, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = reportId ? await actionContext(orgId, reportId) : await actionContext(orgId);
  if (!context.ok) return context;
  const name = nameSchema.safeParse(formData.get("name"));
  if (!name.success) return fail("יש לתקן את השדות המסומנים.", { fieldErrors: { name: name.error.issues[0].message } });
  let raw: unknown;
  try {
    raw = JSON.parse(String(formData.get("spec") ?? ""));
  } catch {
    return fail(INVALID_ARGS);
  }
  const spec = parseSpec(raw);
  if (!spec) return fail(INVALID_ARGS);
  const row = { name: name.data, spec: spec as unknown as Json, shared_roles: rolesOf(formData) };
  let savedId = reportId;
  if (reportId) {
    const { data, error } = await context.supabase.from("custom_reports").update(row).eq("organization_id", orgId).eq("id", reportId).select("id");
    if (error) return fail(saveError(error));
    if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  } else {
    const { data, error } = await context.supabase
      .from("custom_reports")
      .insert({ organization_id: orgId, ...row })
      .select("id")
      .single();
    if (error) return fail(saveError(error));
    savedId = data.id;
  }
  revalidatePath(customReportsPath(orgId));
  redirect(customReportPath(orgId, savedId as string));
}

/** Removes a saved report (its widgets go with it). */
export async function deleteCustomReportAction(orgId: string, reportId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, reportId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("custom_reports").delete().eq("organization_id", orgId).eq("id", reportId).select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו למחוק. נסו שוב."));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(customReportsPath(orgId));
  redirect(customReportsPath(orgId));
}

/** RPT-05: a new dashboard. */
export async function createDashboardAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const name = nameSchema.safeParse(formData.get("name"));
  if (!name.success) return fail("יש לתקן את השדות המסומנים.", { fieldErrors: { name: name.error.issues[0].message } });
  const { data, error } = await context.supabase
    .from("dashboards")
    .insert({ organization_id: orgId, name: name.data, shared_roles: rolesOf(formData) })
    .select("id")
    .single();
  if (error) return fail(saveError(error));
  revalidatePath(dashboardsPath(orgId));
  redirect(dashboardPath(orgId, data.id));
}

/** Renames a dashboard and sets the roles it is shared with. */
export async function updateDashboardAction(orgId: string, dashboardId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, dashboardId);
  if (!context.ok) return context;
  const name = nameSchema.safeParse(formData.get("name"));
  if (!name.success) return fail("יש לתקן את השדות המסומנים.", { fieldErrors: { name: name.error.issues[0].message } });
  const { data, error } = await context.supabase
    .from("dashboards")
    .update({ name: name.data, shared_roles: rolesOf(formData) })
    .eq("organization_id", orgId)
    .eq("id", dashboardId)
    .select("id");
  if (error) return fail(saveError(error));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(dashboardPath(orgId, dashboardId));
  revalidatePath(dashboardsPath(orgId));
  return { ok: true, message: "הדשבורד נשמר." };
}

export async function deleteDashboardAction(orgId: string, dashboardId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, dashboardId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("dashboards").delete().eq("organization_id", orgId).eq("id", dashboardId).select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו למחוק. נסו שוב."));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(dashboardsPath(orgId));
  redirect(dashboardsPath(orgId));
}

/** Puts a saved report on a dashboard, last. */
export async function addWidgetAction(orgId: string, dashboardId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const reportId = String(formData.get("report_id") ?? "");
  if (!isUuid(reportId)) return fail("בחרו דוח.", { fieldErrors: { report_id: "בחרו דוח." } });
  const width = formData.get("width") === "2" ? 2 : 1;
  const context = await actionContext(orgId, dashboardId, reportId);
  if (!context.ok) return context;
  const { data: last, error: readError } = await context.supabase
    .from("dashboard_widgets")
    .select("position")
    .eq("organization_id", orgId)
    .eq("dashboard_id", dashboardId)
    .order("position", { ascending: false })
    .limit(1);
  if (readError) return fail(dbErrorMessage(readError, SAVE_FAILED));
  const position = Math.min(1000, (last[0]?.position ?? -1) + 1);
  const { error } = await context.supabase.from("dashboard_widgets").insert({ organization_id: orgId, dashboard_id: dashboardId, report_id: reportId, position, width });
  if (error) return fail(dbErrorMessage(error, SAVE_FAILED));
  revalidatePath(dashboardPath(orgId, dashboardId));
  return { ok: true, message: "הדוח נוסף לדשבורד." };
}

export async function removeWidgetAction(orgId: string, dashboardId: string, widgetId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, dashboardId, widgetId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase
    .from("dashboard_widgets")
    .delete()
    .eq("organization_id", orgId)
    .eq("dashboard_id", dashboardId)
    .eq("id", widgetId)
    .select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו להסיר. נסו שוב."));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(dashboardPath(orgId, dashboardId));
  return ok();
}

const widthArg = z.union([z.literal(1), z.literal(2)]);

export async function setWidgetWidthAction(orgId: string, dashboardId: string, widgetId: string, width: 1 | 2): Promise<ActionResult> {
  if (!validArg(widthArg, width)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, dashboardId, widgetId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase
    .from("dashboard_widgets")
    .update({ width })
    .eq("organization_id", orgId)
    .eq("dashboard_id", dashboardId)
    .eq("id", widgetId)
    .select("id");
  if (error) return fail(dbErrorMessage(error, SAVE_FAILED));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(dashboardPath(orgId, dashboardId));
  return ok();
}

const orderArg = z.array(z.string().refine(isUuid)).min(1).max(20);

/** The widgets in their new order (drag, or the up / down buttons): each one's position, one row at a time with the user's session. */
export async function reorderWidgetsAction(orgId: string, dashboardId: string, widgetIds: string[]): Promise<ActionResult> {
  if (!validArg(orderArg, widgetIds) || new Set(widgetIds).size !== widgetIds.length) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, dashboardId);
  if (!context.ok) return context;
  for (const [position, id] of widgetIds.entries()) {
    const { data, error } = await context.supabase
      .from("dashboard_widgets")
      .update({ position })
      .eq("organization_id", orgId)
      .eq("dashboard_id", dashboardId)
      .eq("id", id)
      .select("id");
    if (error) return fail(dbErrorMessage(error, SAVE_FAILED));
    if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  }
  revalidatePath(dashboardPath(orgId, dashboardId));
  return ok();
}

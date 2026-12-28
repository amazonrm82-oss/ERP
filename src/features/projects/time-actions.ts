"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { actionContext } from "@/lib/action-context";
import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { fail, formValues, ok, FORM_INVALID, type ActionResult, type FormState } from "@/lib/action-result";
import { isCalendarDate } from "@/lib/calendar-date";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { parseMoneyToAgorot } from "@/lib/format";
import { orderPath, ordersPath } from "@/features/orders/paths";

import { TIME_DESCRIPTION_MAX, parseDuration } from "./model";
import { projectPath, timePath } from "./paths";

// PRJ-04: hours with the person's own session. The database decides who writes whose hours (app.time_entry_access), the
// plan key (feature:time_tracking), the links (time_entry:link) and the stopwatch's clock.

const uuid = z.string().uuid();
const target = z.object({ projectId: uuid.nullable(), taskId: uuid.nullable() }).refine((v) => v.projectId !== null || v.taskId !== null);

function text(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

function revalidateTime(orgId: string, projectId: string | null) {
  revalidatePath(timePath(orgId));
  if (projectId) revalidatePath(projectPath(orgId, projectId));
}

/** A finished entry typed by hand: project (or a task), date, duration, description, billable. */
export async function addTimeEntryAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const fieldErrors: Record<string, string> = {};
  const projectRaw = text(formData, "project_id");
  const taskRaw = text(formData, "task_id");
  const projectId = projectRaw === "" ? null : projectRaw;
  const taskId = taskRaw === "" ? null : taskRaw;
  if ((projectId && !uuid.safeParse(projectId).success) || (taskId && !uuid.safeParse(taskId).success)) fieldErrors.project_id = "הפרויקט שנבחר אינו ברשימה.";
  else if (!projectId && !taskId) fieldErrors.project_id = "בחרו פרויקט.";
  const date = text(formData, "entry_date");
  if (!isCalendarDate(date)) fieldErrors.entry_date = "תאריך לא תקין.";
  const minutes = parseDuration(text(formData, "duration"));
  if (minutes === null) fieldErrors.duration = "כתבו משך, למשל 1:30 או 45 דקות כ-0:45 (עד 24 שעות).";
  const description = text(formData, "description");
  if (description.length > TIME_DESCRIPTION_MAX) fieldErrors.description = `התיאור ארוך מדי (עד ${TIME_DESCRIPTION_MAX} תווים).`;
  if (Object.keys(fieldErrors).length > 0) return fail(FORM_INVALID, { fieldErrors, values: formValues(formData) });
  const { error } = await context.supabase.from("time_entries").insert({
    organization_id: orgId,
    user_id: context.user.id,
    project_id: projectId,
    task_id: taskId,
    entry_date: date,
    minutes,
    description: description === "" ? null : description,
    billable: formData.get("billable") === "on",
  });
  if (error) return fail(error.code === "42501" ? NOT_FOUND_OR_FORBIDDEN : dbErrorMessage(error, "לא הצלחנו לשמור את השעות. נסו שוב."), { values: formValues(formData) });
  revalidateTime(orgId, projectId);
  return { ok: true, message: "השעות נשמרו." };
}

/** Starts the person's stopwatch on a project or task; one runs at a time, so a running one is stopped first. */
export async function startTimerAction(orgId: string, on: unknown): Promise<ActionResult> {
  if (!validArg(target, on)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const running = await context.supabase.from("time_entries").select("id").eq("organization_id", orgId).eq("user_id", context.user.id).not("running_since", "is", null);
  if (running.error) return fail(dbErrorMessage(running.error, "לא הצלחנו לבדוק אם השעון כבר פועל. נסו שוב."));
  for (const row of running.data ?? []) {
    const stopped = await context.supabase.rpc("time_entry_stop", { p_org: orgId, p_id: row.id });
    if (stopped.error) return fail(dbErrorMessage(stopped.error, "לא הצלחנו לעצור את השעון הקודם."));
  }
  const { error } = await context.supabase.from("time_entries").insert({
    organization_id: orgId,
    user_id: context.user.id,
    project_id: on.projectId,
    task_id: on.taskId,
    // the database sets the start to its own now(); this only marks the entry as running
    running_since: new Date().toISOString(),
  });
  if (error) return fail(error.code === "42501" ? NOT_FOUND_OR_FORBIDDEN : dbErrorMessage(error, "לא הצלחנו להפעיל את השעון. נסו שוב."));
  revalidateTime(orgId, on.projectId);
  return ok();
}

/** Stops a running stopwatch; the database counts the minutes. */
export async function stopTimerAction(orgId: string, entryId: string, projectId: string | null): Promise<ActionResult> {
  if (projectId !== null && !validArg(uuid, projectId)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, entryId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.rpc("time_entry_stop", { p_org: orgId, p_id: entryId });
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לעצור את השעון. נסו שוב."));
  if (data === null) return fail("השעון כבר נעצר.");
  revalidateTime(orgId, projectId);
  return ok();
}

/** Marks or unmarks an entry as billable. */
export async function setBillableAction(orgId: string, entryId: string, billable: unknown): Promise<ActionResult> {
  if (typeof billable !== "boolean") return fail(INVALID_ARGS);
  const context = await actionContext(orgId, entryId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("time_entries").update({ billable }).eq("organization_id", orgId).eq("id", entryId).select("project_id");
  if (error) return fail(dbErrorMessage(error));
  if (!data || data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidateTime(orgId, data[0].project_id);
  return ok();
}

export async function deleteTimeEntryAction(orgId: string, entryId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, entryId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("time_entries").delete().eq("organization_id", orgId).eq("id", entryId).select("project_id");
  if (error) return fail(dbErrorMessage(error));
  if (!data || data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidateTime(orgId, data[0].project_id);
  return ok();
}

/** PRJ-05: at most this many entries go into one billing (the database's own cap). */
const BILL_ENTRIES_MAX = 500;

/**
 * PRJ-05 (owner (906) ב): every billable, finished, not yet billed entry of the project the person reads becomes a line per
 * employee and rate (owner (1010) ב, (1019) ב) of a draft order of the project's customer (a new draft, or one picked), priced by the
 * employee's rate of the day, else the hourly price typed, else the project's rate. The database
 * (public.project_bill_hours, invoker) judges the rights, the order rules and the hours again, and marks them billed.
 */
export async function billProjectHoursAction(orgId: string, projectId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  if (!uuid.safeParse(projectId).success) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, projectId);
  if (!context.ok) return context;
  const values = formValues(formData);
  // owner (1019) ב: the employee's own rate of the day prices their hours; the typed price fills only hours with no rate, so
  // it may be left empty (then the project's hourly rate, else the database refuses with project_bill:no_rate)
  const priceText = text(formData, "hourly_price");
  const price = priceText === "" ? null : parseMoneyToAgorot(priceText);
  if (priceText !== "" && (price === null || price <= 0 || price > 100000000)) {
    return fail(FORM_INVALID, { fieldErrors: { hourly_price: "כתבו מחיר לשעה בשקלים, למשל 250." }, values });
  }
  const orderRaw = text(formData, "order_id");
  const orderId = orderRaw === "" || orderRaw === "new" ? null : orderRaw;
  if (orderId !== null && !uuid.safeParse(orderId).success) return fail(FORM_INVALID, { fieldErrors: { order_id: "ההזמנה שנבחרה אינה ברשימה." }, values });
  const { data: rows, error: readError } = await context.supabase
    .from("time_entries")
    .select("id")
    .eq("organization_id", orgId)
    .eq("project_id", projectId)
    .eq("billable", true)
    .not("minutes", "is", null)
    .is("billed_order_line_id", null)
    .order("entry_date")
    .order("id")
    .limit(BILL_ENTRIES_MAX);
  if (readError) return fail(dbErrorMessage(readError), { values });
  const ids = (rows ?? []).map((row) => row.id);
  if (ids.length === 0) return fail("אין שעות לחיוב שעוד לא חויבו.", { values });
  const { data, error } = await context.supabase.rpc("project_bill_hours", {
    p_org: orgId,
    p_project: projectId,
    p_entries: ids,
    p_unit_price_agorot: price,
    p_order: orderId,
  });
  if (error) return fail(error.code === "42501" ? NOT_FOUND_OR_FORBIDDEN : dbErrorMessage(error, "לא הצלחנו להעביר את השעות להזמנה. נסו שוב."), { values });
  const made = data && typeof data === "object" && !Array.isArray(data) ? (data as { order_id?: unknown }) : {};
  revalidatePath(projectPath(orgId, projectId));
  revalidatePath(ordersPath(orgId));
  if (typeof made.order_id === "string" && uuid.safeParse(made.order_id).success) redirect(orderPath(orgId, made.order_id));
  return { ok: true, message: "השעות נוספו להזמנה." };
}

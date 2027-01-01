"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { meetingTimes } from "@/features/meetings/schema";
import { actionContext } from "@/lib/action-context";
import { INVALID_ARGS, booleanArg, validArg } from "@/lib/action-args";
import { fail, formValues, ok, FORM_INVALID, type ActionResult, type FormState } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { TIME_ZONE } from "@/lib/app";

import { cleanResourceName, parsePickerAnswer, resourceKind, type PickerAnswer } from "./model";
import { calendarResourcesPath } from "./paths";

// CAL-17: owners and admins of a writable business whose plan holds `calendar_resources` add and change resources;
// switching one off and removing one need no plan. RLS and the database's guard refuse everyone else.

const NAME_TAKEN = "כבר יש משאב בשם הזה. בחרו שם אחר.";

function readResource(formData: FormData): { ok: true; values: { name: string; kind: "room" | "equipment" } } | { ok: false; fieldErrors: Record<string, string> } {
  const name = cleanResourceName(formData.get("name"));
  if (!name.ok) return { ok: false, fieldErrors: { name: name.message } };
  return { ok: true, values: { name: name.value, kind: resourceKind(formData.get("kind")) } };
}

function saveFailed(error: { code?: string } | null, fallback: string): string {
  if (error?.code === "23505") return NAME_TAKEN;
  return dbErrorMessage(error, fallback);
}

export async function addCalendarResourceAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const read = readResource(formData);
  if (!read.ok) return fail(FORM_INVALID, { fieldErrors: read.fieldErrors, values: formValues(formData) });
  const { error } = await context.supabase.from("calendar_resources").insert({ organization_id: orgId, ...read.values });
  if (error) return fail(saveFailed(error, "לא הצלחנו להוסיף את המשאב. נסו שוב."), { values: formValues(formData) });
  revalidatePath(calendarResourcesPath(orgId));
  return ok();
}

export async function updateCalendarResourceAction(orgId: string, resourceId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, resourceId);
  if (!context.ok) return context;
  const read = readResource(formData);
  if (!read.ok) return fail(FORM_INVALID, { fieldErrors: read.fieldErrors, values: formValues(formData) });
  const { data, error } = await context.supabase
    .from("calendar_resources")
    .update(read.values)
    .eq("organization_id", orgId)
    .eq("id", resourceId)
    .select("id");
  if (error) return fail(saveFailed(error, "לא הצלחנו לשמור את המשאב. נסו שוב."), { values: formValues(formData) });
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN, { values: formValues(formData) });
  revalidatePath(calendarResourcesPath(orgId));
  return ok();
}

/** A resource switched off stays on the meetings that hold it and is no longer offered. */
export async function setCalendarResourceActiveAction(orgId: string, resourceId: string, isActive: boolean): Promise<ActionResult> {
  if (!validArg(booleanArg, isActive)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, resourceId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase
    .from("calendar_resources")
    .update({ is_active: isActive === true })
    .eq("organization_id", orgId)
    .eq("id", resourceId)
    .select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(calendarResourcesPath(orgId));
  return ok();
}

/** Removing a resource frees every meeting that held it (the audit log keeps the history). */
export async function deleteCalendarResourceAction(orgId: string, resourceId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, resourceId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("calendar_resources").delete().eq("organization_id", orgId).eq("id", resourceId).select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(calendarResourcesPath(orgId));
  return ok();
}

const pickerArgs = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  start_time: z.string().regex(/^\d{2}:\d{2}$/),
  end_time: z.string().regex(/^\d{2}:\d{2}$/),
  buffer_before: z.number().int().min(0).max(240),
  buffer_after: z.number().int().min(0).max(240),
  meeting_id: z.string().uuid().nullable(),
});

/**
 * The meeting form's picker: every active resource (and those the edited meeting holds) with free or taken for the form's
 * time and buffers. Null data = nothing to show (no key and nothing held, or a time the form cannot judge yet).
 */
export async function meetingResourcePickerAction(orgId: string, args: z.infer<typeof pickerArgs>): Promise<ActionResult<PickerAnswer | null>> {
  if (!validArg(pickerArgs, args)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, ...(args.meeting_id ? [args.meeting_id] : []));
  if (!context.ok) return context;
  if (args.end_time <= args.start_time) return ok(null);
  const { data: org, error: orgError } = await context.supabase.from("organizations").select("timezone").eq("id", orgId).maybeSingle();
  if (orgError) return fail(dbErrorMessage(orgError));
  const times = meetingTimes(args.date, args.start_time, args.end_time, org?.timezone || TIME_ZONE);
  const { data, error } = await context.supabase.rpc("calendar_resources_for_meeting", {
    p_org: orgId,
    p_starts: times.starts_at,
    p_ends: times.ends_at,
    p_before: args.buffer_before,
    p_after: args.buffer_after,
    p_exclude: args.meeting_id,
  });
  if (error) return fail(dbErrorMessage(error));
  return ok(parsePickerAnswer(data));
}

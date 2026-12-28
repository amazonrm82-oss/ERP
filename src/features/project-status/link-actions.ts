"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { actionContext } from "@/lib/action-context";
import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { fail, formValues, ok, FORM_INVALID, type ActionResult, type FormState } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { siteOrigin } from "@/lib/site-origin";
import { projectPath } from "@/features/projects/paths";

import { CUSTOMER_NOTE_MAX, PROJECT_STATUS_TOKEN, publicProjectStatusPath } from "./public";

// PRJ-07: a project's status link and the note for the customer, with the user's session. The database decides who may
// (whoever may edit the project; making a link needs the plan key and a writable business).

const CANNOT = "רק מי שיכול לערוך את הפרויקט יוצר ומבטל קישור לעדכון הלקוח.";
const writeError = (error: { code?: string; message?: string; hint?: string }) => (error.code === "42501" ? CANNOT : dbErrorMessage(error));
const uuid = z.guid();

/** A new link (public.project_status_link_create). Shown once: only its hash is kept; the previous link stops. */
export async function createProjectStatusLinkAction(orgId: string, projectId: string): Promise<ActionResult<{ url: string }>> {
  if (!validArg(uuid, projectId)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, projectId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.rpc("project_status_link_create", { p_org: orgId, p_project: projectId });
  if (error) return fail(writeError(error));
  if (typeof data !== "string" || !PROJECT_STATUS_TOKEN.test(data)) return fail("לא הצלחנו ליצור קישור. נסו שוב.");
  revalidatePath(projectPath(orgId, projectId));
  return ok({ url: `${await siteOrigin()}${publicProjectStatusPath(data)}` });
}

/** Turns the project's link off; the page answers "not found" from now on. */
export async function revokeProjectStatusLinkAction(orgId: string, projectId: string): Promise<ActionResult> {
  if (!validArg(uuid, projectId)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, projectId);
  if (!context.ok) return context;
  const { error } = await context.supabase.rpc("project_status_link_revoke", { p_org: orgId, p_project: projectId });
  if (error) return fail(writeError(error));
  revalidatePath(projectPath(orgId, projectId));
  return ok();
}



/** The status note the customer sees on the link (an empty field clears it). */
export async function updateCustomerNoteAction(orgId: string, projectId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  if (!uuid.safeParse(projectId).success) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, projectId);
  if (!context.ok) return context;
  const raw = formData.get("customer_status_note");
  const note = typeof raw === "string" ? raw.replace(/\r\n?/g, "\n").trim() : "";
  if (note.length > CUSTOMER_NOTE_MAX || /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\u2028\u2029\ufeff]/.test(note)) {
    return fail(FORM_INVALID, { fieldErrors: { customer_status_note: `העדכון ארוך מדי או מכיל תווים לא תקינים (עד ${CUSTOMER_NOTE_MAX} תווים).` }, values: formValues(formData) });
  }
  const { data, error } = await context.supabase
    .from("projects")
    .update({ customer_status_note: note === "" ? null : note })
    .eq("organization_id", orgId)
    .eq("id", projectId)
    .select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לשמור. נסו שוב."), { values: formValues(formData) });
  if (!data || data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(projectPath(orgId, projectId));
  return { ok: true, message: "העדכון ללקוח נשמר." };
}

"use server";

import { revalidatePath } from "next/cache";

import { actionContext } from "@/lib/action-context";
import { booleanArg, INVALID_ARGS, validArg } from "@/lib/action-args";
import { fail, formValues, invalid, ok, type ActionResult, type FormState } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { pick } from "@/lib/validation";

import { callScriptsPath } from "./paths";
import { callScriptSchema } from "./schema";

const FIELDS = ["kind", "title", "body", "stage_id"] as const;

/** PLB-02: a new script at the end of the list (owners and admins; the database decides). */
export async function createCallScriptAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const parsed = callScriptSchema.safeParse(pick(formData, FIELDS));
  if (!parsed.success) return invalid(parsed.error, formData);
  const last = await context.supabase.from("call_scripts").select("position").eq("organization_id", orgId).order("position", { ascending: false }).limit(1);
  if (last.error) return fail(dbErrorMessage(last.error));
  const { error } = await context.supabase.from("call_scripts").insert({ organization_id: orgId, ...parsed.data, position: (last.data[0]?.position ?? -1) + 1 });
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לשמור. נסו שוב."), { values: formValues(formData) });
  revalidatePath(callScriptsPath(orgId));
  return { ok: true, message: "נשמר." };
}

export async function updateCallScriptAction(orgId: string, scriptId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, scriptId);
  if (!context.ok) return context;
  const parsed = callScriptSchema.safeParse(pick(formData, FIELDS));
  if (!parsed.success) return invalid(parsed.error, formData);
  const { data, error } = await context.supabase.from("call_scripts").update(parsed.data).eq("organization_id", orgId).eq("id", scriptId).select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לשמור. נסו שוב."), { values: formValues(formData) });
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(callScriptsPath(orgId));
  return { ok: true, message: "נשמר." };
}

export async function setCallScriptActiveAction(orgId: string, scriptId: string, active: boolean): Promise<ActionResult> {
  if (!validArg(booleanArg, active)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, scriptId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("call_scripts").update({ is_active: active }).eq("organization_id", orgId).eq("id", scriptId).select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(callScriptsPath(orgId));
  return ok();
}

export async function deleteCallScriptAction(orgId: string, scriptId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, scriptId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("call_scripts").delete().eq("organization_id", orgId).eq("id", scriptId).select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(callScriptsPath(orgId));
  return ok();
}

"use server";

import { revalidatePath } from "next/cache";

import { actionContext } from "@/lib/action-context";
import { INVALID_ARGS, booleanArg, validArg } from "@/lib/action-args";
import { fail, formValues, invalid, ok, type ActionResult, type FormState } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { pick } from "@/lib/validation";

import { ticketSettingsPath } from "./paths";
import { cannedReplySchema } from "./schema";

// TKT-04: the canned replies (owners and admins; RLS decides)
const CANNOT_SETTINGS = "את התגובות המוכנות מנהלים בעלים ומנהלי מערכת.";

function refreshSettings(orgId: string) {
  revalidatePath(ticketSettingsPath(orgId));
}

export async function addCannedReplyAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const parsed = cannedReplySchema.safeParse(pick(formData, ["name", "body"]));
  if (!parsed.success) return invalid(parsed.error, formData);
  const { error } = await context.supabase
    .from("ticket_canned_replies")
    .insert({ organization_id: orgId, name: parsed.data.name, body: parsed.data.body, position: 100 });
  if (error) {
    if (error.code === "23505") return fail("כבר יש תגובה בשם הזה.", { values: formValues(formData) });
    return fail(error.code === "42501" ? CANNOT_SETTINGS : dbErrorMessage(error), { values: formValues(formData) });
  }
  refreshSettings(orgId);
  return ok(undefined, "התגובה נוספה.");
}

export async function updateCannedReplyAction(orgId: string, replyId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, replyId);
  if (!context.ok) return context;
  const parsed = cannedReplySchema.safeParse(pick(formData, ["name", "body"]));
  if (!parsed.success) return invalid(parsed.error, formData);
  const { data, error } = await context.supabase
    .from("ticket_canned_replies")
    .update({ name: parsed.data.name, body: parsed.data.body })
    .eq("organization_id", orgId)
    .eq("id", replyId)
    .select("id");
  if (error) return fail(error.code === "23505" ? "כבר יש תגובה בשם הזה." : dbErrorMessage(error), { values: formValues(formData) });
  if (data.length === 0) return fail(CANNOT_SETTINGS);
  refreshSettings(orgId);
  return ok(undefined, "נשמר.");
}

export async function setCannedReplyActiveAction(orgId: string, replyId: string, active: unknown): Promise<ActionResult> {
  if (!validArg(booleanArg, active)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, replyId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase
    .from("ticket_canned_replies")
    .update({ is_active: active })
    .eq("organization_id", orgId)
    .eq("id", replyId)
    .select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(CANNOT_SETTINGS);
  refreshSettings(orgId);
  return ok();
}

export async function deleteCannedReplyAction(orgId: string, replyId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, replyId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("ticket_canned_replies").delete().eq("organization_id", orgId).eq("id", replyId).select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  refreshSettings(orgId);
  return ok();
}

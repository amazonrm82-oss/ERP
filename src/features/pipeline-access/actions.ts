"use server";

import { revalidatePath } from "next/cache";

import { actionContext } from "@/lib/action-context";
import { fail, ok, type ActionResult, type FormState } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";

import { ACCESS_LEVELS, parseSubject, type AccessLevel } from "./model";
import { pipelineAccessPath } from "./paths";

// PRM-04: owners and admins of a writable business whose plan holds `granular_permissions` add rules; removing one needs
// no plan. RLS and app.pipeline_access_guard judge every call again.

export async function addPipelineAccessAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const pipelineId = String(formData.get("pipeline_id") ?? "");
  const context = await actionContext(orgId, pipelineId);
  if (!context.ok) return context;
  const subject = parseSubject(String(formData.get("subject") ?? ""));
  const level = String(formData.get("level") ?? "");
  if (!subject) return fail("בחרו למי הכלל חל.");
  if (!(ACCESS_LEVELS as readonly string[]).includes(level)) return fail("בחרו מה מותר.");
  const { error } = await context.supabase
    .from("pipeline_access")
    .insert({ organization_id: orgId, pipeline_id: pipelineId, level: level as AccessLevel, ...subject });
  if (error) {
    if (error.code === "23505") return fail("כבר יש כלל כזה לתהליך המכירה הזה.");
    return fail(dbErrorMessage(error, "לא הצלחנו להוסיף את הכלל. נסו שוב."));
  }
  revalidatePath(pipelineAccessPath(orgId));
  return { ok: true, message: "הכלל נוסף." };
}

/** PRM-04 (review H2): open a pipeline with no rule left to everyone again. */
export async function openPipelineAccessAction(orgId: string, pipelineId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, pipelineId);
  if (!context.ok) return context;
  const { error } = await context.supabase.rpc("pipeline_access_open", { p_org: orgId, p_pipeline: pipelineId });
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לפתוח את תהליך המכירה. נסו שוב."));
  revalidatePath(pipelineAccessPath(orgId));
  return ok();
}

export async function removePipelineAccessAction(orgId: string, ruleId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, ruleId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("pipeline_access").delete().eq("organization_id", orgId).eq("id", ruleId).select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו להסיר את הכלל. נסו שוב."));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(pipelineAccessPath(orgId));
  return ok();
}

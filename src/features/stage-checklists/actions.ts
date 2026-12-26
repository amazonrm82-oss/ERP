"use server";

import { revalidatePath } from "next/cache";

import { actionContext } from "@/lib/action-context";
import { booleanArg, INVALID_ARGS, validArg } from "@/lib/action-args";
import { fail, formValues, invalid, ok, type ActionResult, type FormState } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { paths } from "@/lib/paths";
import { pick } from "@/lib/validation";

import { stageChecklistsPath } from "./paths";
import { itemSchema } from "./schema";

/** PLB-01: a new item at the end of a stage's checklist (owners and admins; the database decides). */
export async function createItemAction(orgId: string, stageId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, stageId);
  if (!context.ok) return context;
  const parsed = itemSchema.safeParse(pick(formData, ["label", "is_required"]));
  if (!parsed.success) return invalid(parsed.error, formData);
  const last = await context.supabase
    .from("stage_checklist_items")
    .select("position")
    .eq("organization_id", orgId)
    .eq("stage_id", stageId)
    .order("position", { ascending: false })
    .limit(1);
  if (last.error) return fail(dbErrorMessage(last.error));
  const { error } = await context.supabase.from("stage_checklist_items").insert({
    organization_id: orgId,
    stage_id: stageId,
    label: parsed.data.label,
    is_required: parsed.data.is_required,
    position: (last.data[0]?.position ?? -1) + 1,
  });
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לשמור את הפריט. נסו שוב."), { values: formValues(formData) });
  revalidatePath(stageChecklistsPath(orgId));
  return { ok: true, message: "הפריט נוסף." };
}

export async function setItemRequiredAction(orgId: string, itemId: string, required: boolean): Promise<ActionResult> {
  if (!validArg(booleanArg, required)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, itemId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase
    .from("stage_checklist_items")
    .update({ is_required: required })
    .eq("organization_id", orgId)
    .eq("id", itemId)
    .select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(stageChecklistsPath(orgId));
  return ok();
}

export async function deleteItemAction(orgId: string, itemId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, itemId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("stage_checklist_items").delete().eq("organization_id", orgId).eq("id", itemId).select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(stageChecklistsPath(orgId));
  return ok();
}

/** A deal's tick on an item of its current stage, or its removal (whoever may edit the deal; the database decides). */
export async function toggleCheckAction(orgId: string, dealId: string, itemId: string, done: boolean): Promise<ActionResult> {
  if (!validArg(booleanArg, done)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, dealId, itemId);
  if (!context.ok) return context;
  if (done) {
    const { error } = await context.supabase
      .from("deal_stage_checks")
      .upsert({ organization_id: orgId, deal_id: dealId, item_id: itemId }, { onConflict: "organization_id,deal_id,item_id", ignoreDuplicates: true });
    if (error) return fail(dbErrorMessage(error));
  } else {
    const { data, error } = await context.supabase.from("deal_stage_checks").delete().eq("organization_id", orgId).eq("deal_id", dealId).eq("item_id", itemId).select("id");
    if (error) return fail(dbErrorMessage(error));
    if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  }
  revalidatePath(paths.deal(orgId, dealId));
  return ok();
}

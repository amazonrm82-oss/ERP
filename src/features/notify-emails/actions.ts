"use server";

import { revalidatePath } from "next/cache";

import { actionContext } from "@/lib/action-context";
import { fail, type FormState } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";
import { paths } from "@/lib/paths";

import { notifyEmailKindsFromForm } from "./settings";

const SAVE_FAILED = "לא הצלחנו לשמור. נסו שוב.";

/**
 * USR-02 (owner (823) ב): the person's own switch per kind of notification email, on the person's settings row of this business
 * (the daily summary's row; own row only; update and select back, insert when there was none, update again once on 23505).
 */
export async function saveNotifyEmailKindsAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) {
    return context;
  }
  const kinds = notifyEmailKindsFromForm((name) => formData.get(name));
  const update = () =>
    context.supabase
      .from("digest_settings")
      .update({ notify_email_kinds: kinds })
      .eq("organization_id", orgId)
      .eq("user_id", context.user.id)
      .select("id");
  let result = await update();
  if (!result.error && (result.data ?? []).length === 0) {
    const inserted = await context.supabase.from("digest_settings").insert({ organization_id: orgId, notify_email_kinds: kinds }).select("id");
    result = inserted.error?.code === "23505" ? await update() : inserted;
  }
  if (result.error) {
    return fail(dbErrorMessage(result.error, SAVE_FAILED));
  }
  if ((result.data ?? []).length === 0) {
    return fail(SAVE_FAILED);
  }
  revalidatePath(paths.settingsAccount(orgId));
  return { ok: true, message: kinds.length > 0 ? "התראות המייל נשמרו." : "התראות המייל כבויות." };
}

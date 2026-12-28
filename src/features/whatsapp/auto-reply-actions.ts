"use server";

import { revalidatePath } from "next/cache";

import { actionContext } from "@/lib/action-context";
import { fail, formValues, type FormState } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";

import { parseAutoReplyForm } from "./auto-reply";
import { whatsappSettingsPath } from "./cloud/paths";

const SAVE_FAILED = "לא הצלחנו לשמור. נסו שוב.";

/**
 * WA-07 (owner (1025) א): the automatic WhatsApp reply outside working hours, its text and its routing menu, on the business's
 * one org_message_settings row. The user's session decides (owners and admins of a writable business; 0 rows = not permitted);
 * the database judges the text, the menu and the service rule (trigger org_message_settings_auto_reply_check).
 */
export async function saveAutoReplyAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const parsed = parseAutoReplyForm((name) => {
    const value = formData.get(name);
    return typeof value === "string" ? value : null;
  });
  if (!parsed.ok) return fail(parsed.message, { values: formValues(formData) });
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const values = parsed.values;
  const update = () => context.supabase.from("org_message_settings").update(values).eq("organization_id", orgId).select("id");

  let { data, error } = await update();
  if (!error && (data?.length ?? 0) === 0) {
    const inserted = await context.supabase.from("org_message_settings").insert({ organization_id: orgId, ...values }).select("id");
    if (inserted.error?.code === "23505") {
      ({ data, error } = await update());
    } else if (inserted.error?.code === "42501") {
      data = [];
      error = null;
    } else {
      ({ data, error } = inserted);
    }
  }
  if (error) return fail(dbErrorMessage(error, SAVE_FAILED), { values: formValues(formData) });
  if ((data?.length ?? 0) === 0) return fail(NOT_FOUND_OR_FORBIDDEN, { values: formValues(formData) });
  revalidatePath(whatsappSettingsPath(orgId));
  return { ok: true, message: "ההגדרה נשמרה." };
}

"use server";

import { revalidatePath } from "next/cache";

import { documentSettingsPath } from "@/features/tax/paths";
import { actionContext } from "@/lib/action-context";
import { fail, type FormState } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";

const NOT_ADMIN = "רק בעלים ומנהלי מערכת יכולים לשנות את ההגדרה.";

/**
 * SUB-08, owner (789) ב: the business's switch for the customer's card-update message, on its one documents-settings row with
 * the user's session: updated first, inserted only when there is none, updated once more when the insert lost a race (no
 * upsert: its DO UPDATE names organization_id, which has no UPDATE grant). Switching it off cancels the waiting messages
 * (the database's trigger).
 */
export async function saveCardUpdateNoticeAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const value = { recurring_charge_customer_notice: formData.get("recurring_charge_customer_notice") === "on" };
  const table = () => context.supabase.from("org_document_settings");
  const update = () => table().update(value).eq("organization_id", orgId).select("id");
  let result = await update();
  if (!result.error && result.data.length === 0) {
    const inserted = await table()
      .insert({ organization_id: orgId, ...value })
      .select("id");
    result = inserted.error?.code === "23505" ? await update() : inserted;
  }
  if (result.error) return fail(result.error.code === "42501" ? NOT_ADMIN : dbErrorMessage(result.error));
  if (result.data.length === 0) return fail(NOT_ADMIN);
  revalidatePath(documentSettingsPath(orgId));
  return { ok: true, message: "ההגדרה נשמרה." };
}

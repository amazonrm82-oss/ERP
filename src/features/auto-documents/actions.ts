"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { documentSettingsPath } from "@/features/tax/paths";
import { actionContext } from "@/lib/action-context";
import { fail, formValues, invalid, type FormState } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";
import { pick } from "@/lib/validation";

import { PAYMENT_LINK_DOCUMENTS, RECURRING_CYCLE_DOCUMENTS } from "./settings";

const NOT_ADMIN = "רק בעלים ומנהלי מערכת יכולים לשנות את ההגדרה.";

const schema = z.object({
  recurring_cycle_document: z.enum(RECURRING_CYCLE_DOCUMENTS, { message: "בחרו איזה מסמך להפיק בכל מחזור." }),
  payment_link_document: z.enum(PAYMENT_LINK_DOCUMENTS, { message: "בחרו איזה מסמך להפיק אחרי תשלום בקישור." }),
});

/**
 * SUB-02, LNK-04: the automatic documents, on the business's one documents-settings row with the user's session: updated first,
 * inserted only when there is none, updated once more when the insert lost a race (no upsert: its DO UPDATE names
 * organization_id, which has no UPDATE grant).
 */
export async function saveAutoDocumentsAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const parsed = schema.safeParse(pick(formData, ["recurring_cycle_document", "payment_link_document"]));
  if (!parsed.success) return invalid(parsed.error, formData);
  const values = { values: formValues(formData) };
  const table = () => context.supabase.from("org_document_settings");
  const update = () => table().update(parsed.data).eq("organization_id", orgId).select("id");
  let result = await update();
  if (!result.error && result.data.length === 0) {
    const inserted = await table()
      .insert({ organization_id: orgId, ...parsed.data })
      .select("id");
    result = inserted.error?.code === "23505" ? await update() : inserted;
  }
  if (result.error) return fail(result.error.code === "42501" ? NOT_ADMIN : dbErrorMessage(result.error), values);
  if (result.data.length === 0) return fail(NOT_ADMIN, values);
  revalidatePath(documentSettingsPath(orgId));
  return { ok: true, message: "ההגדרה נשמרה." };
}

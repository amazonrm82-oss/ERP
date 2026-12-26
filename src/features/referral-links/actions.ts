"use server";

import { revalidatePath } from "next/cache";

import { actionContext } from "@/lib/action-context";
import { fail, type FormState } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";
import { isUuid, paths } from "@/lib/paths";

/** RET-04: makes the contact's referral link on a web form, with the user's session (RLS and the plan key decide). */
export async function createReferralLinkAction(orgId: string, contactId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const formId = formData.get("form_id");
  if (typeof formId !== "string" || !isUuid(formId)) return fail("יש לבחור טופס.");
  const context = await actionContext(orgId, contactId);
  if (!context.ok) return context;
  const { error } = await context.supabase
    .from("referral_links")
    .insert({ organization_id: orgId, contact_id: contactId, form_id: formId })
    .select("id")
    .single();
  if (error) {
    if (error.code === "23505") return fail("ללקוח כבר יש קישור הפניה פעיל. רעננו את הדף.");
    if (error.code === "42501") return fail("אין הרשאה ליצור קישור הפניה ללקוח הזה, או שהטופס אינו פעיל.");
    return fail(dbErrorMessage(error));
  }
  revalidatePath(paths.contact(orgId, contactId));
  return { ok: true, message: "הקישור נוצר." };
}

/** RET-04: revokes the live link (its maker or an owner/admin); the leads that came through it keep their mark. */
export async function revokeReferralLinkAction(orgId: string, contactId: string, linkId: string, _prev: FormState, _formData: FormData): Promise<FormState> {
  void _formData;
  const context = await actionContext(orgId, contactId, linkId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase
    .from("referral_links")
    .update({ revoked_at: new Date().toISOString() })
    .eq("organization_id", orgId)
    .eq("id", linkId)
    .select("id");
  if (error) return fail(dbErrorMessage(error));
  if (!data || data.length === 0) return fail("רק מי שיצר את הקישור, או בעלים ומנהלי מערכת, יכולים לבטל אותו.");
  revalidatePath(paths.contact(orgId, contactId));
  return { ok: true, message: "הקישור בוטל." };
}

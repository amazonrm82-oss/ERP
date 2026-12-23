"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { actionContext } from "@/lib/action-context";
import { fail, ok, type ActionResult, type FormState } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";

import { inviteEmailRefusalText } from "./model";
import { accountantHomePath, accountantSettingsPath } from "./paths";

// CHN-03: the owner invites the business's one accountant by their sign-in email; owners, admins and the accountant revoke
// it; the person the email names accepts (with two-step verification) or declines. The database judges every rule again.

const emailSchema = z.string().trim().toLowerCase().email("כתובת האימייל לא תקינה.").max(254, "כתובת האימייל ארוכה מדי.");

export async function inviteAccountantAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const email = emailSchema.safeParse(formData.get("email") ?? "");
  if (!email.success) {
    const message = email.error.issues[0]?.message ?? "כתובת האימייל לא תקינה.";
    return fail(message, { fieldErrors: { email: message }, values: { email: String(formData.get("email") ?? "") } });
  }
  const { error } = await context.supabase.rpc("accountant_access_invite", { p_org: orgId, p_email: email.data });
  if (error) {
    return fail(error.code === "42501" ? "רק בעל העסק מזמין רואה חשבון." : dbErrorMessage(error, "לא הצלחנו לשלוח את ההזמנה. נסו שוב."), {
      values: { email: email.data },
    });
  }
  revalidatePath(accountantSettingsPath(orgId));
  return ok(undefined, "ההזמנה נשמרה, ומייל ההזמנה בדרך כשהשליחה זמינה.");
}

const revoked = z.object({ ok: z.literal(true), already: z.boolean() });

export async function revokeAccountantAction(orgId: string, grantId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, grantId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.rpc("accountant_access_revoke", { p_org: orgId, p_id: grantId });
  if (error) return fail(error.code === "42501" ? NOT_FOUND_OR_FORBIDDEN : dbErrorMessage(error, "לא הצלחנו לבטל את הגישה. נסו שוב."));
  if (!revoked.safeParse(data).success) return fail("לא הצלחנו לבטל את הגישה. נסו שוב.");
  revalidatePath(accountantSettingsPath(orgId));
  revalidatePath(accountantHomePath);
  return ok();
}

/** The accountant answers an invitation addressed to their sign-in email. */
export async function answerAccountantInvitationAction(grantId: string, accept: boolean): Promise<ActionResult> {
  // the grant id stands in for the business id here: the person is not a member of the business
  const context = await actionContext(grantId);
  if (!context.ok) return context;
  if (typeof accept !== "boolean") return fail("הבקשה אינה תקינה. רעננו את הדף ונסו שוב.");
  const { error } = await context.supabase.rpc("accountant_access_answer", { p_id: grantId, p_accept: accept });
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לענות להזמנה. נסו שוב."));
  revalidatePath(accountantHomePath);
  return ok();
}

const emailAnswer = z.union([z.object({ ok: z.literal(true) }), z.object({ ok: z.literal(false), reason: z.string() })]);

/** CHN-03 (owner (829) ב): the owner sends the invitation email again (the member invitations' daily caps hold). */
export async function resendAccountantInviteEmailAction(orgId: string, grantId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, grantId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.rpc("accountant_access_email", { p_org: orgId, p_id: grantId });
  if (error) return fail(error.code === "42501" ? "רק בעל העסק שולח את ההזמנה." : dbErrorMessage(error, "לא הצלחנו לשלוח את ההזמנה באימייל. נסו שוב."));
  const answer = emailAnswer.safeParse(data);
  if (!answer.success) return fail("לא הצלחנו לשלוח את ההזמנה באימייל. נסו שוב.");
  if (!answer.data.ok) return fail(inviteEmailRefusalText(answer.data.reason));
  revalidatePath(accountantSettingsPath(orgId));
  return ok(undefined, "מייל ההזמנה בדרך.");
}

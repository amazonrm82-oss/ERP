"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { actionContext } from "@/lib/action-context";
import { fail, formValues, invalid, type FormState } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { pick } from "@/lib/validation";

import { cancellationPolicyPath } from "./paths";
import { POLICY_FIELD_NAMES, cancellationPolicySchema } from "./policy";

const SAVE_FAILED = "לא הצלחנו לשמור. נסו שוב.";

/**
 * PKG-04: saves the business's cancellation policy with the user's session (owners and admins of a writable business, RLS; 0 rows =
 * not permitted). Updates the row, or inserts it the first time; a first save racing another hits the unique key and updates.
 */
export async function saveCancellationPolicyAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const parsed = cancellationPolicySchema.safeParse(pick(formData, POLICY_FIELD_NAMES));
  if (!parsed.success) return invalid(parsed.error, formData);
  const values = parsed.data;
  const update = () => context.supabase.from("cancellation_policies").update(values).eq("organization_id", orgId).select("id");

  let { data, error } = await update();
  if (!error && (data?.length ?? 0) === 0) {
    const inserted = await context.supabase.from("cancellation_policies").insert({ organization_id: orgId, ...values }).select("id");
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
  revalidatePath(cancellationPolicyPath(orgId));
  return { ok: true, message: "המדיניות נשמרה." };
}

const waiveSchema = z.object({ reason: z.string().trim().min(1, "צריך לכתוב סיבה").max(500, "עד 500 תווים") });

/** PKG-04: waives what the policy did to a meeting (owners, admins and managers who read it; the database decides). */
export async function waiveMeetingPolicyAction(orgId: string, eventId: string, meetingPath: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, eventId);
  if (!context.ok) return context;
  const parsed = waiveSchema.safeParse(pick(formData, ["reason"]));
  if (!parsed.success) return invalid(parsed.error, formData);
  const { error } = await context.supabase.rpc("meeting_policy_waive", { p_org: orgId, p_event: eventId, p_reason: parsed.data.reason });
  if (error) return fail(dbErrorMessage(error, SAVE_FAILED), { values: formValues(formData) });
  if (meetingPath.startsWith(`/o/${orgId}/`)) revalidatePath(meetingPath);
  return { ok: true, message: "המדיניות בוטלה לפגישה הזאת." };
}

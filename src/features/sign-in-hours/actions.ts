"use server";

import { revalidatePath } from "next/cache";

import { parseWorkingHours, type WorkingHours } from "@/features/profile/working-hours";
import { actionContext } from "@/lib/action-context";
import { fail, type FormState } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";

import { signInHoursSettingsPath } from "./paths";

const FAILED = "לא הצלחנו לשמור את שעות הכניסה. נסו שוב.";
const NO_DAY = "יש לסמן לפחות יום אחד שבו אפשר להיכנס.";
// the database refuses hours while the business's time zone is not a real one (hint org:timezone)
const ZONE_UNKNOWN = "אזור הזמן של העסק אינו מוכר. תקנו אותו בפרטי העסק ואז שמרו את שעות הכניסה.";

function saveFailed(error: { hint?: string | null; message: string; code?: string }): FormState {
  return fail(error.hint === "org:timezone" ? ZONE_UNKNOWN : dbErrorMessage(error, FAILED));
}

type Context = Extract<Awaited<ReturnType<typeof actionContext>>, { ok: true }>;

// one row per business: update and select back, insert only when none changed, retry the update once on 23505
async function writeHours(context: Context, orgId: string, hours: WorkingHours | null): Promise<FormState> {
  const update = () =>
    context.supabase.from("org_sign_in_hours").update({ hours }).eq("organization_id", orgId).select("id");
  const first = await update();
  if (first.error) return saveFailed(first.error);
  if (first.data.length > 0) return null;
  const inserted = await context.supabase.from("org_sign_in_hours").insert({ organization_id: orgId, hours }).select("id");
  if (!inserted.error) return inserted.data.length > 0 ? null : fail(NOT_FOUND_OR_FORBIDDEN);
  if (inserted.error.code !== "23505") return saveFailed(inserted.error);
  const again = await update();
  if (again.error) return saveFailed(again.error);
  return again.data.length > 0 ? null : fail(NOT_FOUND_OR_FORBIDDEN);
}

/** USR-15: set the business's sign-in hours (owners and admins; the plan key and RLS decide in the database). */
export async function saveSignInHoursAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const hours = parseWorkingHours(formData);
  if (!hours.ok) return fail(hours.message, { fieldErrors: { working_hours: hours.message } });
  if (Object.keys(hours.hours).length === 0) return fail(NO_DAY, { fieldErrors: { working_hours: NO_DAY } });
  const failed = await writeHours(context, orgId, hours.hours);
  if (failed) return failed;
  revalidatePath(signInHoursSettingsPath(orgId));
  return { ok: true, message: "שעות הכניסה נשמרו." };
}

/** USR-15: remove the restriction (allowed also without the plan key). */
export async function clearSignInHoursAction(orgId: string): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase
    .from("org_sign_in_hours")
    .update({ hours: null })
    .eq("organization_id", orgId)
    .select("id");
  if (error) return fail(dbErrorMessage(error, FAILED));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(signInHoursSettingsPath(orgId));
  return { ok: true, message: "ההגבלה הוסרה. אפשר להיכנס בכל שעה." };
}

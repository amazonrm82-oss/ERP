"use server";

import { revalidatePath } from "next/cache";

import { saveTerms } from "@/features/terminology/save";
import { actionContext } from "@/lib/action-context";
import { fail, invalid, type FormState } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";
import { paths } from "@/lib/paths";
import { pick } from "@/lib/validation";

import { npsScoreSchema, npsSettingsSchema } from "./nps";
import { npsSettingsPath } from "./paths";

type SettingsValues = { enabled: boolean; interval_months: number };

/**
 * RET-03: the business's switch and period, with the user's session (owners and admins of a writable business, RLS; the
 * plan key is judged by the database). Update first, insert only when there is no row yet (never an upsert).
 */
export async function saveNpsSettingsAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const parsed = npsSettingsSchema.safeParse(pick(formData, ["enabled", "interval_months"]));
  if (!parsed.success) return invalid(parsed.error, formData);
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const supabase = context.supabase;
  const result = await saveTerms<SettingsValues>(
    {
      update: (org, v) => supabase.from("nps_settings").update(v).eq("organization_id", org).select("id"),
      insert: (org, v) => supabase.from("nps_settings").insert({ organization_id: org, ...v }).select("id"),
    },
    orgId,
    parsed.data,
  );
  if (!result.ok) {
    if (result.error?.code === "42501") return fail("רק בעלים ומנהלי מערכת של עסק פעיל משנים את סקר ההמלצה.");
    return fail(dbErrorMessage(result.error));
  }
  revalidatePath(npsSettingsPath(orgId));
  return { ok: true, message: "ההגדרות נשמרו." };
}

/** RET-03: a person records the score the customer gave (0..10), today, with the user's session (RLS decides). */
export async function recordNpsScoreAction(orgId: string, contactId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const parsed = npsScoreSchema.safeParse(pick(formData, ["score"]));
  if (!parsed.success) return invalid(parsed.error, formData);
  const context = await actionContext(orgId, contactId);
  if (!context.ok) return context;
  const { error } = await context.supabase
    .from("nps_responses")
    .insert({ organization_id: orgId, contact_id: contactId, score: parsed.data.score })
    .select("id")
    .single();
  if (error) return fail(error.code === "42501" ? "אין הרשאה לרשום ציון ללקוח הזה." : dbErrorMessage(error));
  revalidatePath(paths.contact(orgId, contactId));
  return { ok: true, message: "הציון נשמר." };
}

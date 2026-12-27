"use server";

import { revalidatePath } from "next/cache";

import { saveTerms } from "@/features/terminology/save";
import { actionContext } from "@/lib/action-context";
import { fail, invalid, type FormState } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";
import { paths } from "@/lib/paths";
import { pick } from "@/lib/validation";

import { npsScoreSchema, npsSettingsSchema, npsSurveyChannelSchema, npsSurveySendResult } from "./nps";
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

/**
 * RET-03 follow-up (owner (923) א, (977) א): a person sends the survey to the contact, with the user's session. The database
 * judges everything (the contact as the person reads it, the plan key, the consent of the address, the template, one open
 * survey per contact, 30 a person an hour) and queues one marketing message whose link opens the customer's answer page.
 */
export async function sendNpsSurveyAction(orgId: string, contactId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const parsed = npsSurveyChannelSchema.safeParse(pick(formData, ["channel"]));
  if (!parsed.success) return invalid(parsed.error, formData);
  const context = await actionContext(orgId, contactId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.rpc("nps_survey_send", { p_org: orgId, p_contact: contactId, p_channel: parsed.data.channel });
  if (error) return fail(error.code === "42501" ? "אין הרשאה לשלוח סקר ללקוח הזה." : dbErrorMessage(error));
  const result = npsSurveySendResult(data);
  if (!result.ok) return fail(result.message);
  revalidatePath(paths.contact(orgId, contactId));
  return { ok: true, message: result.channel === "sms" ? "הסקר יישלח ב-SMS." : "הסקר יישלח באימייל." };
}

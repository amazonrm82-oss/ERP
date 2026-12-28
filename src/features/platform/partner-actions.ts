"use server";

import { revalidatePath } from "next/cache";

import { fail, formValues, type FormState } from "@/lib/action-result";
import { sessionCheck } from "@/lib/auth";
import { SESSION_EXPIRED } from "@/lib/errors";
import { isUuid, paths } from "@/lib/paths";
import { createClient } from "@/lib/supabase/server";

import { PARTNER_DAYS_MAX, PARTNER_LABEL_MAX, partnerDays, partnerLabel } from "./partners";

// CHN-04: the platform owner adds and changes partners (logged in the platform log; two-step verification by the database).

function partnerError(error: { code?: string; hint?: string }): string {
  if (error.code === "42501") return "רק בעל הפלטפורמה מנהל שותפים, ורק אחרי אימות דו-שלבי. התחברו מחדש ונסו שוב.";
  if (error.hint === "partner:user") return "לא נמצא חשבון עם כתובת האימייל הזו.";
  if (error.code === "22023") return "הנתונים אינם תקינים: בדקו את השם ואת ימי הניסיון.";
  if (error.code === "P0002") return "השותף לא נמצא.";
  return "הפעולה נכשלה. נסו שוב.";
}

const text = (formData: FormData, name: string) => {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
};

function readFields(formData: FormData): { ok: true; label: string; days: number } | { ok: false; message: string } {
  const label = partnerLabel(text(formData, "label"));
  if (!label) return { ok: false, message: `יש לכתוב שם של עד ${PARTNER_LABEL_MAX} תווים בשורה אחת.` };
  const days = partnerDays(text(formData, "trial_extra_days"));
  if (days === null) return { ok: false, message: `ימי ניסיון נוספים: מספר שלם בין 0 ל-${PARTNER_DAYS_MAX}.` };
  return { ok: true, label, days };
}

/** A new partner; the code is made by the database. */
export async function addPartnerAction(_prev: FormState, formData: FormData): Promise<FormState> {
  if (!(await sessionCheck()).ok) return fail(SESSION_EXPIRED);
  const values = formValues(formData);
  const read = readFields(formData);
  if (!read.ok) return fail(read.message, { values });
  const email = text(formData, "user_email").trim();
  if (email.length > 254) return fail("כתובת האימייל ארוכה מדי.", { values });
  const supabase = await createClient();
  const { error } = await supabase.rpc("platform_partner_add", {
    p_label: read.label,
    p_trial_extra_days: read.days,
    p_user_email: email === "" ? null : email,
  });
  if (error) return fail(partnerError(error), { values });
  revalidatePath(paths.adminPartners);
  return { ok: true, message: "השותף נוסף. הקישור האישי מופיע ברשימה." };
}

/** A partner's name, benefit or switch; the id travels as a hidden field. */
export async function updatePartnerAction(_prev: FormState, formData: FormData): Promise<FormState> {
  if (!(await sessionCheck()).ok) return fail(SESSION_EXPIRED);
  const id = text(formData, "id");
  if (!isUuid(id)) return fail(SESSION_EXPIRED);
  const values = formValues(formData);
  const read = readFields(formData);
  if (!read.ok) return fail(read.message, { values });
  const supabase = await createClient();
  const { error } = await supabase.rpc("platform_partner_update", {
    p_partner: id,
    p_label: read.label,
    p_trial_extra_days: read.days,
    p_active: formData.get("active") === "on",
  });
  if (error) return fail(partnerError(error), { values });
  revalidatePath(paths.adminPartners);
  return { ok: true, message: "השינויים נשמרו." };
}

/** CHN-04 (1005) ב: which Mexuz account is the partner's (by sign-in email; empty = none). The platform owner only. */
export async function setPartnerUserAction(_prev: FormState, formData: FormData): Promise<FormState> {
  if (!(await sessionCheck()).ok) return fail(SESSION_EXPIRED);
  const id = text(formData, "id");
  if (!isUuid(id)) return fail(SESSION_EXPIRED);
  const values = formValues(formData);
  const email = text(formData, "user_email").trim();
  if (email.length > 254) return fail("כתובת האימייל ארוכה מדי.", { values });
  const supabase = await createClient();
  const { error } = await supabase.rpc("platform_partner_set_user", { p_partner: id, p_user_email: email === "" ? null : email });
  if (error) return fail(partnerError(error), { values });
  revalidatePath(paths.adminPartners);
  return { ok: true, message: email === "" ? "החשבון נותק מהשותף." : "החשבון חובר. השותף יראה את הקישור ואת העסקים שלו בעמוד השותפים." };
}

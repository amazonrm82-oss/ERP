"use server";

import { revalidatePath } from "next/cache";

import { fail, formValues, type FormState } from "@/lib/action-result";
import { sessionCheck } from "@/lib/auth";
import { SESSION_EXPIRED } from "@/lib/errors";
import { isUuid, paths } from "@/lib/paths";
import { createClient } from "@/lib/supabase/server";

/**
 * CNS-11: the platform owner or support (owner (950) ב) holds or releases a business's sending to customers
 * (public.platform_set_sending_hold: aal2, logged with the reason). The business cannot lift it.
 */
export async function setSendingHoldAction(orgId: string, held: boolean, _prev: FormState, formData: FormData): Promise<FormState> {
  if (!(await sessionCheck()).ok || !isUuid(orgId) || typeof held !== "boolean") return fail(SESSION_EXPIRED);
  const raw = formData.get("reason");
  const reason = typeof raw === "string" ? raw.trim() : "";
  if (reason === "" || reason.length > 500) return fail("יש לכתוב סיבה (עד 500 תווים).", { values: formValues(formData) });
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_set_sending_hold", { p_org: orgId, p_held: held, p_reason: reason });
  if (error) {
    if (error.code === "42501") return fail("רק בעל הפלטפורמה או צוות התמיכה, אחרי אימות דו-שלבי, משעים שליחה של עסק.", { values: formValues(formData) });
    return fail("הפעולה נכשלה. נסו שוב.", { values: formValues(formData) });
  }
  revalidatePath(paths.adminOrg(orgId));
  revalidatePath(paths.admin);
  const changed = (data as { changed?: unknown } | null)?.changed === true;
  if (!changed) return { ok: true, message: held ? "השליחה של העסק כבר מושעית." : "השליחה של העסק כבר פעילה." };
  return { ok: true, message: held ? "השליחה של העסק ללקוחות הושעתה." : "השליחה של העסק ללקוחות הוחזרה." };
}

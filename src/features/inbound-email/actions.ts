"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { actionContext } from "@/lib/action-context";
import { validArg } from "@/lib/action-args";
import { fail, ok, type ActionResult } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";
import { paths } from "@/lib/paths";

import { inboundEmailSettingsPath } from "./paths";

const intakeAction = z.enum(["on", "off", "renew"]);
type IntakeAction = z.infer<typeof intakeAction>;

const MESSAGES: Record<IntakeAction, string> = {
  on: "הכתובת פעילה.",
  off: "הכתובת כבויה. אימיילים שיגיעו אליה לא ייקלטו.",
  renew: "נוצרה כתובת חדשה. הכתובת הקודמת הפסיקה לקבל אימיילים.",
};

/** CAP-14: switch the intake address on or off, or make a new one (owners and admins; the database judges it). */
export async function setIntakeAddressAction(orgId: string, action: IntakeAction): Promise<ActionResult> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  if (!validArg(intakeAction, action)) return fail("הפעולה לא מוכרת.");
  const { error } = await context.supabase.rpc("email_intake_address_set", { p_org: orgId, p_action: action });
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לעדכן את הכתובת. נסו שוב."));
  revalidatePath(inboundEmailSettingsPath(orgId));
  return ok(undefined, MESSAGES[action]);
}

/** EML-03: a new personal BCC address; the old one stops at once. */
export async function renewBccAddressAction(orgId: string): Promise<ActionResult> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.rpc("email_bcc_address", { p_org: orgId, p_renew: true });
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו ליצור כתובת חדשה. נסו שוב."));
  const row = (data ?? {}) as { local_part?: string; refused?: string };
  if (typeof row.local_part !== "string") {
    return fail(row.refused === "feature" ? "אימייל נכנס אינו כלול בחבילה הנוכחית." : "רק חברי צוות פעילים מקבלים כתובת העתק סמוי.");
  }
  revalidatePath(paths.settingsAccount(orgId));
  return ok(undefined, "נוצרה כתובת חדשה. הכתובת הקודמת הפסיקה לקבל אימיילים.");
}

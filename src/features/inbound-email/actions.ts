"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { actionContext } from "@/lib/action-context";
import { validArg } from "@/lib/action-args";
import { fail, invalid, ok, type ActionResult, type FormState } from "@/lib/action-result";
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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const sharedInboxForm = z.object({
  id: z.union([z.literal(""), z.string().regex(UUID)]),
  label: z.string().trim().min(1, "יש לתת שם לתיבה.").max(40, "עד 40 תווים."),
  // one select carries the assignment and the team: "none", "all" or "team:<uuid>"
  assign: z.union([z.literal("none"), z.literal("all"), z.string().regex(/^team:[0-9a-f-]{36}$/)]),
});

/** EML-07: make a shared inbox or change its name and assignment (owners and admins; the database judges it). */
export async function saveSharedInboxAction(orgId: string, _prev: FormState, formData: FormData): Promise<ActionResult> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const parsed = sharedInboxForm.safeParse({
    id: formData.get("id") ?? "",
    label: formData.get("label") ?? "",
    assign: formData.get("assign") ?? "none",
  });
  if (!parsed.success) return invalid(parsed.error, formData);
  const { id, label, assign } = parsed.data;
  const teamId = assign.startsWith("team:") ? assign.slice(5) : "";
  if (teamId !== "" && !UUID.test(teamId)) return fail("יש לבחור צוות של העסק.");
  const { error } = await context.supabase.rpc("shared_inbox_save", {
    p_org: orgId,
    p_id: id === "" ? null : id,
    p_label: label,
    p_assign_mode: assign === "none" ? "none" : "round_robin",
    p_team: teamId === "" ? null : teamId,
  });
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לשמור את התיבה. נסו שוב."));
  revalidatePath(inboundEmailSettingsPath(orgId));
  return ok(undefined, id === "" ? "התיבה נוצרה." : "התיבה נשמרה.");
}

const SHARED_MESSAGES: Record<IntakeAction, string> = {
  on: "התיבה פעילה.",
  off: "התיבה כבויה. אימיילים שיגיעו אליה לא ייקלטו.",
  renew: "נוצרה כתובת חדשה לתיבה. הכתובת הקודמת הפסיקה לקבל אימיילים.",
};

/** EML-07: switch a shared inbox on or off, or give it a new address that replaces the old one at once. */
export async function setSharedInboxAction(orgId: string, inboxId: string, action: IntakeAction): Promise<ActionResult> {
  const context = await actionContext(orgId, inboxId);
  if (!context.ok) return context;
  if (!validArg(intakeAction, action)) return fail("הפעולה לא מוכרת.");
  const { error } = await context.supabase.rpc("shared_inbox_set", { p_org: orgId, p_id: inboxId, p_action: action });
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לעדכן את התיבה. נסו שוב."));
  revalidatePath(inboundEmailSettingsPath(orgId));
  return ok(undefined, SHARED_MESSAGES[action]);
}

/** TKT-02 (owner (1026) ב): each email to a shared inbox also opens a support ticket (owners/admins; the tickets key to switch on). */
export async function setSharedInboxTicketsAction(orgId: string, inboxId: string, on: boolean): Promise<ActionResult> {
  const context = await actionContext(orgId, inboxId);
  if (!context.ok) return context;
  if (!validArg(z.boolean(), on)) return fail("הפעולה לא מוכרת.");
  const { error } = await context.supabase.rpc("shared_inbox_tickets_set", { p_org: orgId, p_id: inboxId, p_on: on });
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לעדכן את התיבה. נסו שוב."));
  revalidatePath(inboundEmailSettingsPath(orgId));
  return ok(undefined, on ? "מעכשיו כל אימייל לתיבה יפתח פנייה לשירות." : "אימיילים לתיבה לא יפתחו יותר פניות לשירות.");
}

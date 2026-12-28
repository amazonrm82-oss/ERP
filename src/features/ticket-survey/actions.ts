"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { actionContext } from "@/lib/action-context";
import { validArg } from "@/lib/action-args";
import { fail, ok, type ActionResult } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";

import { ticketSettingsPath } from "@/features/tickets/paths";

/** TKT-05: switch the closed ticket's survey on or off (owners/admins; the tickets key to switch on; the database judges it). */
export async function setTicketSurveyAction(orgId: string, enabled: boolean): Promise<ActionResult> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  if (!validArg(z.boolean(), enabled)) return fail("הפעולה לא מוכרת.");
  const { error } = await context.supabase.rpc("ticket_survey_set", { p_org: orgId, p_enabled: enabled });
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לשמור. נסו שוב."));
  revalidatePath(ticketSettingsPath(orgId));
  return ok(undefined, enabled ? "הסקר הופעל." : "הסקר כובה.");
}

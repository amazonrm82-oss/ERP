"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { actionContext } from "@/lib/action-context";
import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { fail, formValues, invalid, ok, type FormState } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";
import { pick } from "@/lib/validation";

import { TICKET_PRIORITIES } from "./model";
import { ticketSettingsPath } from "./paths";
import { hoursToMinutes, ticketTargetSchema } from "./schema";

// TKT-03: the response and resolution targets per priority (owners and admins; RLS decides)
const CANNOT_SETTINGS = "את יעדי הזמן מנהלים בעלים ומנהלי מערכת.";

function refreshSettings(orgId: string) {
  revalidatePath(ticketSettingsPath(orgId));
}

/** TKT-03: one priority's targets, typed in working hours. */
export async function saveTicketTargetAction(orgId: string, priority: string, _prev: FormState, formData: FormData): Promise<FormState> {
  if (!validArg(z.enum(TICKET_PRIORITIES), priority)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const parsed = ticketTargetSchema.safeParse(pick(formData, ["response_hours", "resolve_hours"]));
  if (!parsed.success) return invalid(parsed.error, formData);
  const values = {
    response_minutes: hoursToMinutes(parsed.data.response_hours, 5),
    resolve_minutes: hoursToMinutes(parsed.data.resolve_hours, 15),
  };
  const updated = await context.supabase
    .from("ticket_targets")
    .update(values)
    .eq("organization_id", orgId)
    .eq("priority", priority)
    .select("id");
  if (updated.error) return fail(dbErrorMessage(updated.error), { values: formValues(formData) });
  if (updated.data.length === 0) {
    const inserted = await context.supabase.from("ticket_targets").insert({ organization_id: orgId, priority, ...values }).select("id");
    if (inserted.error) return fail(inserted.error.code === "42501" ? CANNOT_SETTINGS : dbErrorMessage(inserted.error), { values: formValues(formData) });
  }
  refreshSettings(orgId);
  return ok(undefined, "היעדים נשמרו. הם חלים על פניות חדשות ועל פנייה שהעדיפות שלה משתנה.");
}


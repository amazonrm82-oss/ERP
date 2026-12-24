"use server";

import { randomUUID } from "node:crypto";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { actionContext } from "@/lib/action-context";
import { booleanArg, INVALID_ARGS, validArg } from "@/lib/action-args";
import { fail, ok, type ActionResult } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";
import { paths } from "@/lib/paths";

import { icsSecretContext, sealIcsUrl } from "./secret-server";
import { normalizeIcsUrl } from "./url";

const labelSchema = z.string().trim().min(1, "יש לתת ליומן שם.").max(60, "השם ארוך מדי (עד 60 תווים).").regex(/^[^\p{Cc}]*$/u, "השם מכיל תווים לא תקינים.");

/**
 * GAP-07 (owner (825) א): adds an external calendar of the person's own. The address is checked by API-04's rule, encrypted
 * here (INT-02) and only its envelope and host reach the database (public.external_calendar_add, which judges the person, the
 * business and the 3-calendar cap). The address is never returned, logged or shown again.
 */
export async function addExternalCalendarAction(orgId: string, _prev: unknown, formData: FormData): Promise<ActionResult> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const label = labelSchema.safeParse(String(formData.get("label") ?? ""));
  if (!label.success) return fail(label.error.issues[0]?.message ?? "השם אינו תקין.");
  const url = normalizeIcsUrl(String(formData.get("url") ?? ""));
  if (!url.ok) return fail(url.message);
  const id = randomUUID();
  const envelope = sealIcsUrl(url.url, icsSecretContext(orgId, id, context.user.id));
  if (!envelope) return fail("חיבור יומנים חיצוניים עוד לא הופעל במערכת. נסו שוב מאוחר יותר.");
  const { error } = await context.supabase.rpc("external_calendar_add", {
    p_org: orgId,
    p_id: id,
    p_label: label.data,
    p_host: url.host,
    p_envelope: envelope,
  });
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו להוסיף את היומן. נסו שוב."));
  revalidatePath(paths.settingsAccount(orgId));
  return ok();
}

/** Switches the person's calendar on or off (off = its busy time no longer counts and it is not read). */
export async function setExternalCalendarActiveAction(orgId: string, calendarId: string, active: boolean): Promise<ActionResult> {
  const context = await actionContext(orgId, calendarId);
  if (!context.ok) return context;
  if (!validArg(booleanArg, active)) return fail(INVALID_ARGS);
  const { data, error } = await context.supabase
    .from("external_calendars")
    .update({ is_active: active })
    .eq("organization_id", orgId)
    .eq("id", calendarId)
    .select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לשמור. נסו שוב."));
  if (!data || data.length === 0) return fail("היומן לא נמצא.");
  revalidatePath(paths.settingsAccount(orgId));
  return ok();
}

/** Removes the person's calendar, its stored address and its busy time. */
export async function removeExternalCalendarAction(orgId: string, calendarId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, calendarId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("external_calendars").delete().eq("organization_id", orgId).eq("id", calendarId).select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו להסיר את היומן. נסו שוב."));
  if (!data || data.length === 0) return fail("היומן לא נמצא.");
  revalidatePath(paths.settingsAccount(orgId));
  return ok();
}

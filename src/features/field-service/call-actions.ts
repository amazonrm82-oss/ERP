"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { actionContext } from "@/lib/action-context";
import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { fail, formValues, ok, FORM_INVALID, type ActionResult, type FormState } from "@/lib/action-result";
import { TIME_ZONE } from "@/lib/app";
import { isCalendarDate } from "@/lib/calendar-date";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { zonedIso } from "@/lib/format";

import { isServiceCallStatus, SERVICE_CALL_DESCRIPTION_MAX, SERVICE_CALL_STATUSES, SERVICE_CALL_TYPE_NAME_MAX } from "./model";
import { fieldServiceSettingsPath, serviceCallPath, serviceCallsPath } from "./paths";

// FSM-02: every write runs with the person's own session; RLS and the database's guards decide (0 rows, 42501,
// feature:field_service, service_call:*). These actions only read the form and name the refusal in Hebrew.

const uuid = z.string().uuid();
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

function text(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

function optionalId(formData: FormData, key: string): string | null | undefined {
  const value = text(formData, key);
  if (value === "") return null;
  return uuid.safeParse(value).success ? value : undefined;
}

type CallValues = {
  type_id: string | null;
  asset_id: string | null;
  technician_id: string | null;
  window_start: string | null;
  window_end: string | null;
  status: (typeof SERVICE_CALL_STATUSES)[number];
  description: string | null;
  contact_id: string | null;
  company_id: string | null;
  deal_id: string | null;
  ticket_id: string | null;
};

function readCall(formData: FormData, timeZone: string): { values: CallValues } | { fieldErrors: Record<string, string> } {
  const fieldErrors: Record<string, string> = {};
  const description = text(formData, "description");
  if (description.length > SERVICE_CALL_DESCRIPTION_MAX) fieldErrors.description = `התיאור ארוך מדי (עד ${SERVICE_CALL_DESCRIPTION_MAX} תווים).`;
  const status = text(formData, "status") || "open";
  if (!isServiceCallStatus(status)) fieldErrors.status = "הסטטוס אינו ברשימה.";
  const day = text(formData, "window_date");
  const from = text(formData, "window_from");
  const until = text(formData, "window_until");
  let windowStart: string | null = null;
  let windowEnd: string | null = null;
  if (day !== "" || from !== "" || until !== "") {
    if (!isCalendarDate(day)) fieldErrors.window_date = "בחרו יום הגעה.";
    if (!TIME.test(from)) fieldErrors.window_from = "שעה לא תקינה.";
    if (until !== "" && !TIME.test(until)) fieldErrors.window_until = "שעה לא תקינה.";
    else if (until !== "" && TIME.test(from) && until <= from) fieldErrors.window_until = "סוף החלון צריך להיות אחרי תחילתו.";
    if (!fieldErrors.window_date && !fieldErrors.window_from && !fieldErrors.window_until) {
      windowStart = zonedIso(day, from, timeZone);
      windowEnd = until === "" ? null : zonedIso(day, until, timeZone);
    }
  }
  const ids = {
    type_id: optionalId(formData, "type_id"),
    asset_id: optionalId(formData, "asset_id"),
    technician_id: optionalId(formData, "technician_id"),
    contact_id: optionalId(formData, "contact_id"),
    company_id: optionalId(formData, "company_id"),
    deal_id: optionalId(formData, "deal_id"),
    ticket_id: optionalId(formData, "ticket_id"),
  };
  for (const [key, value] of Object.entries(ids)) if (value === undefined) fieldErrors[key] = "הבחירה אינה ברשימה.";
  if (ids.contact_id === null && ids.company_id === null) fieldErrors.contact_id = "בחרו איש קשר או חברה.";
  if (Object.keys(fieldErrors).length > 0) return { fieldErrors };
  return {
    values: {
      type_id: ids.type_id ?? null,
      asset_id: ids.asset_id ?? null,
      technician_id: ids.technician_id ?? null,
      window_start: windowStart,
      window_end: windowEnd,
      status: status as CallValues["status"],
      description: description || null,
      contact_id: ids.contact_id ?? null,
      company_id: ids.company_id ?? null,
      deal_id: ids.deal_id ?? null,
      ticket_id: ids.ticket_id ?? null,
    },
  };
}

function revalidateCalls(orgId: string, callId?: string) {
  revalidatePath(serviceCallsPath(orgId));
  if (callId) revalidatePath(serviceCallPath(orgId, callId));
}

/** The business's own time zone (the arrival window is typed in it), read with the person's session. */
async function zoneOf(supabase: Extract<Awaited<ReturnType<typeof actionContext>>, { ok: true }>["supabase"], orgId: string): Promise<string> {
  const { data, error } = await supabase.from("organizations").select("timezone").eq("id", orgId).maybeSingle();
  // a failed read keeps the default zone; the database judges the write anyway
  return error ? TIME_ZONE : ((data?.timezone as string | null | undefined) ?? TIME_ZONE);
}

/** FSM-02: a new service call, by hand or opened from a ticket or a deal (the form carries where it came from). */
export async function createServiceCallAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const read = readCall(formData, await zoneOf(context.supabase, orgId));
  if ("fieldErrors" in read) return fail(FORM_INVALID, { fieldErrors: read.fieldErrors, values: formValues(formData) });
  const fromValue = text(formData, "source");
  const source = fromValue === "ticket" && read.values.ticket_id ? "ticket" : fromValue === "deal" && read.values.deal_id ? "deal" : "manual";
  const { data, error } = await context.supabase
    .from("service_calls")
    .insert({ organization_id: orgId, ...read.values, source })
    .select("id")
    .single();
  if (error || !data) {
    return fail(error?.code === "42501" ? NOT_FOUND_OR_FORBIDDEN : dbErrorMessage(error, "לא הצלחנו לפתוח את הקריאה. נסו שוב."), { values: formValues(formData) });
  }
  revalidateCalls(orgId);
  redirect(serviceCallPath(orgId, data.id));
}

/** FSM-02: the call's details (whoever may edit its customer record). */
export async function updateServiceCallAction(orgId: string, callId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, callId);
  if (!context.ok) return context;
  const read = readCall(formData, await zoneOf(context.supabase, orgId));
  if ("fieldErrors" in read) return fail(FORM_INVALID, { fieldErrors: read.fieldErrors, values: formValues(formData) });
  const { data, error } = await context.supabase.from("service_calls").update(read.values).eq("organization_id", orgId).eq("id", callId).select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לשמור את הקריאה. נסו שוב."), { values: formValues(formData) });
  if (!data || data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN, { values: formValues(formData) });
  revalidateCalls(orgId, callId);
  return ok(undefined, "הקריאה נשמרה.");
}

/** FSM-02: moves a call's status (also the call's technician, who may change nothing else). */
export async function setServiceCallStatusAction(orgId: string, callId: string, status: unknown): Promise<ActionResult> {
  if (!validArg(z.enum(SERVICE_CALL_STATUSES), status)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, callId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("service_calls").update({ status }).eq("organization_id", orgId).eq("id", callId).select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לעדכן את הסטטוס. נסו שוב."));
  if (!data || data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidateCalls(orgId, callId);
  return ok();
}

/** FSM-02: removes a call (whoever may edit its customer record). */
export async function deleteServiceCallAction(orgId: string, callId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, callId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("service_calls").delete().eq("organization_id", orgId).eq("id", callId).select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו למחוק את הקריאה. נסו שוב."));
  if (!data || data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidateCalls(orgId);
  redirect(serviceCallsPath(orgId));
}

// ----------------------------------------------------------------------------
// The types (a managed list of owners and admins)
// ----------------------------------------------------------------------------

function typeName(formData: FormData): string | null {
  const name = text(formData, "name");
  if (name === "" || name.length > SERVICE_CALL_TYPE_NAME_MAX || [...name].some((ch) => ch.charCodeAt(0) < 32)) return null;
  return name;
}

const NAME_TAKEN = "כבר יש סוג בשם הזה. בחרו שם אחר.";

/** FSM-02: a new type of service call. */
export async function addServiceCallTypeAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const name = typeName(formData);
  if (!name) return fail(FORM_INVALID, { fieldErrors: { name: `כתבו שם עד ${SERVICE_CALL_TYPE_NAME_MAX} תווים.` }, values: formValues(formData) });
  const { data: last, error: readError } = await context.supabase.from("service_call_types").select("position").eq("organization_id", orgId).order("position", { ascending: false }).limit(1);
  if (readError) return fail(dbErrorMessage(readError, "לא הצלחנו להוסיף את הסוג."), { values: formValues(formData) });
  const position = ((last?.[0]?.position as number | undefined) ?? -1) + 1;
  const { error } = await context.supabase.from("service_call_types").insert({ organization_id: orgId, name, position });
  if (error) return fail(error.code === "23505" ? NAME_TAKEN : error.code === "42501" ? NOT_FOUND_OR_FORBIDDEN : dbErrorMessage(error, "לא הצלחנו להוסיף את הסוג."), { values: formValues(formData) });
  revalidatePath(fieldServiceSettingsPath(orgId));
  return ok(undefined, "הסוג נוסף.");
}

/** FSM-02: renames a type, or switches it on or off. */
export async function updateServiceCallTypeAction(orgId: string, typeId: string, patch: unknown): Promise<ActionResult> {
  const schema = z.object({ name: z.string().trim().min(1).max(SERVICE_CALL_TYPE_NAME_MAX).optional(), is_active: z.boolean().optional() }).strict();
  if (!validArg(schema, patch)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, typeId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("service_call_types").update(schema.parse(patch)).eq("organization_id", orgId).eq("id", typeId).select("id");
  if (error) return fail(error.code === "23505" ? NAME_TAKEN : dbErrorMessage(error, "לא הצלחנו לשמור את הסוג."));
  if (!data || data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(fieldServiceSettingsPath(orgId));
  return ok();
}

/** FSM-02: removes a type no call uses (one in use is switched off instead; hint service_call_type:in_use). */
export async function deleteServiceCallTypeAction(orgId: string, typeId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, typeId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("service_call_types").delete().eq("organization_id", orgId).eq("id", typeId).select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו למחוק את הסוג."));
  if (!data || data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(fieldServiceSettingsPath(orgId));
  return ok();
}

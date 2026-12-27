"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import type { SearchPickerResult } from "@/components/ui/search-picker";
import { pickerQuery, SEARCH_PICKER_MAX_HITS } from "@/components/ui/search-picker-logic";
import { actionContext } from "@/lib/action-context";
import { INVALID_ARGS, booleanArg, optionalTextArg, validArg } from "@/lib/action-args";
import { fail, formValues, invalid, ok, type ActionResult, type FormState } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";
import { textSearchFilter } from "@/lib/search";
import { pick } from "@/lib/validation";

import { getTicketsAccess } from "./access";
import { TICKET_CHANNELS, TICKET_STATUSES } from "./model";
import { ticketPath, ticketSettingsPath, ticketsPath } from "./paths";
import { TICKET_FIELDS, ticketCategorySchema, ticketReplySchema, ticketSchema } from "./schema";

// TKT-01 .. TKT-04: tickets and their lists, written with the user's session (RLS decides). Any writer opens a ticket;
// whoever may edit it changes it; owners and admins manage the categories, the targets and the canned replies.

const CANNOT_WRITE = "אין לכם הרשאה לשנות את הפנייה הזו.";
const CANNOT_DELETE = "רק בעלים, מנהלי מערכת ומנהלי הצוות יכולים להעביר פנייה לסל המחזור ולשחזר אותה.";
// TKT review 2: without the plan key tickets are read-only (the database refuses too, hint feature:tickets)
const NOT_IN_PLAN = "פניות שירות לא כלולות בחבילה של העסק, ולכן אי אפשר לפתוח או לשנות פניות. כדי לחזור לעבוד עם פניות, שדרגו את החבילה.";

async function inPlan(orgId: string): Promise<boolean> {
  return (await getTicketsAccess(orgId)).inPlan;
}

const CANNOT_SETTINGS = "את הגדרות פניות השירות מנהלים בעלים ומנהלי מערכת.";

function refresh(orgId: string, ticketId?: string) {
  revalidatePath(ticketsPath(orgId));
  if (ticketId) revalidatePath(ticketPath(orgId, ticketId));
}

/** TKT-01 / TKT-02 part one: a ticket opened by hand; on success the browser goes to it. */
export async function createTicketAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  if (!(await inPlan(orgId))) return fail(NOT_IN_PLAN, { values: formValues(formData) });
  const parsed = ticketSchema.safeParse(pick(formData, TICKET_FIELDS));
  if (!parsed.success) return invalid(parsed.error, formData);
  const values = parsed.data;
  const { data, error } = await context.supabase
    .from("tickets")
    .insert({ organization_id: orgId, ...values })
    .select("id")
    .single();
  if (error) {
    return fail(error.code === "42501" ? "אין לכם הרשאה לפתוח פנייה." : dbErrorMessage(error, "לא הצלחנו לשמור את הפנייה. נסו שוב."), {
      values: formValues(formData),
    });
  }
  refresh(orgId);
  redirect(ticketPath(orgId, data.id));
}

/** Changes a ticket's details (the same form as a new one). */
export async function updateTicketAction(orgId: string, ticketId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, ticketId);
  if (!context.ok) return context;
  if (!(await inPlan(orgId))) return fail(NOT_IN_PLAN, { values: formValues(formData) });
  const parsed = ticketSchema.safeParse(pick(formData, TICKET_FIELDS));
  if (!parsed.success) return invalid(parsed.error, formData);
  const { data, error } = await context.supabase
    .from("tickets")
    .update(parsed.data)
    .eq("organization_id", orgId)
    .eq("id", ticketId)
    .select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לשמור. נסו שוב."), { values: formValues(formData) });
  if (data.length === 0) return fail(CANNOT_WRITE);
  refresh(orgId, ticketId);
  return ok(undefined, "הפנייה נשמרה.");
}

/** A quick status move from the ticket page ("בטיפול", "נפתרה", "סגורה", reopen). */
export async function setTicketStatusAction(orgId: string, ticketId: string, status: unknown): Promise<ActionResult> {
  if (!validArg(z.enum(TICKET_STATUSES), status)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, ticketId);
  if (!context.ok) return context;
  if (!(await inPlan(orgId))) return fail(NOT_IN_PLAN);
  const { data, error } = await context.supabase.from("tickets").update({ status }).eq("organization_id", orgId).eq("id", ticketId).select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(CANNOT_WRITE);
  refresh(orgId, ticketId);
  return ok();
}

/**
 * Owner (942) ב: deleting moves a ticket to the recycle bin (owners, admins and the team's managers; the database decides).
 * A binned ticket is removed for good 30 days later.
 */
export async function deleteTicketAction(orgId: string, ticketId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, ticketId);
  if (!context.ok) return context;
  if (!(await inPlan(orgId))) return fail(NOT_IN_PLAN);
  const { data, error } = await context.supabase
    .from("tickets")
    .update({ deleted_at: new Date().toISOString() })
    .eq("organization_id", orgId)
    .eq("id", ticketId)
    .is("deleted_at", null)
    .select("id");
  if (error) return fail(error.code === "42501" ? CANNOT_DELETE : dbErrorMessage(error));
  if (data.length === 0) return fail(CANNOT_DELETE);
  refresh(orgId, ticketId);
  redirect(ticketsPath(orgId));
}

/** Takes a ticket out of the recycle bin (the same people who may bin it). */
export async function restoreTicketAction(orgId: string, ticketId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, ticketId);
  if (!context.ok) return context;
  if (!(await inPlan(orgId))) return fail(NOT_IN_PLAN);
  const { data, error } = await context.supabase
    .from("tickets")
    .update({ deleted_at: null })
    .eq("organization_id", orgId)
    .eq("id", ticketId)
    .not("deleted_at", "is", null)
    .select("id");
  if (error) return fail(error.code === "42501" ? CANNOT_DELETE : dbErrorMessage(error));
  if (data.length === 0) return fail(CANNOT_DELETE);
  refresh(orgId, ticketId);
  return ok(undefined, "הפנייה שוחזרה.");
}

/** Removes a binned ticket for good (owners and admins only; the database decides). */
export async function purgeTicketAction(orgId: string, ticketId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, ticketId);
  if (!context.ok) return context;
  if (!(await inPlan(orgId))) return fail(NOT_IN_PLAN);
  const { data, error } = await context.supabase
    .from("tickets")
    .delete()
    .eq("organization_id", orgId)
    .eq("id", ticketId)
    .not("deleted_at", "is", null)
    .select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail("רק בעלים ומנהלי מערכת מוחקים פנייה לצמיתות, ורק מסל המחזור.");
  refresh(orgId);
  redirect(`${ticketsPath(orgId)}?scope=trash`);
}

/**
 * Owner (938) ב: logs a reply given to the customer. The first one is the ticket's first response (the database stamps it,
 * and a "new" ticket becomes "open"). Whoever may change the ticket logs it; nothing is sent from here.
 */
export async function logTicketReplyAction(orgId: string, ticketId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, ticketId);
  if (!context.ok) return context;
  if (!(await inPlan(orgId))) return fail(NOT_IN_PLAN, { values: formValues(formData) });
  const parsed = ticketReplySchema.safeParse(pick(formData, ["channel", "body"]));
  if (!parsed.success) return invalid(parsed.error, formData);
  const { error } = await context.supabase
    .from("ticket_replies")
    .insert({ organization_id: orgId, ticket_id: ticketId, channel: parsed.data.channel, body: parsed.data.body });
  if (error) {
    return fail(error.code === "42501" ? CANNOT_WRITE : dbErrorMessage(error, "לא הצלחנו לרשום את התשובה. נסו שוב."), { values: formValues(formData) });
  }
  refresh(orgId, ticketId);
  return ok(undefined, "התשובה נרשמה.");
}

/**
 * Owner (981) ג: a canned reply logged as a reply given to the customer ("רישום כתשובה"), through the same reply log. The
 * note is the reply's own text as the business saved it (read here, at most 5,000 characters); copying it or opening
 * WhatsApp alone logs nothing.
 */
export async function logCannedReplyAction(orgId: string, ticketId: string, replyId: string, channel: unknown): Promise<ActionResult> {
  if (!validArg(z.enum(TICKET_CHANNELS), channel)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, ticketId, replyId);
  if (!context.ok) return context;
  if (!(await inPlan(orgId))) return fail(NOT_IN_PLAN);
  const { data: canned, error: readError } = await context.supabase
    .from("ticket_canned_replies")
    .select("body")
    .eq("organization_id", orgId)
    .eq("id", replyId)
    .eq("is_active", true)
    .maybeSingle();
  if (readError) return fail(dbErrorMessage(readError));
  if (!canned) return fail("התגובה המוכנה כבר לא ברשימה. רעננו את הדף.");
  const { error } = await context.supabase
    .from("ticket_replies")
    .insert({ organization_id: orgId, ticket_id: ticketId, channel, body: canned.body.slice(0, 5000) });
  if (error) return fail(error.code === "42501" ? CANNOT_WRITE : dbErrorMessage(error, "לא הצלחנו לרשום את התשובה. נסו שוב."));
  refresh(orgId, ticketId);
  return ok(undefined, "התשובה נרשמה.");
}

/** The company picker of the ticket form: live companies whose folded name holds the query (RLS decides). */
export async function searchTicketCompaniesAction(orgId: string, query: string): Promise<SearchPickerResult> {
  if (!validArg(optionalTextArg(100), query) || typeof query !== "string") return { hits: [] };
  const term = pickerQuery(query);
  if (term === null) return { hits: [] };
  const filter = textSearchFilter(term);
  if (!filter) return { hits: [] };
  const context = await actionContext(orgId);
  if (!context.ok) return { error: context.message };
  const { data, error } = await context.supabase
    .from("companies")
    .select("id, name")
    .eq("organization_id", orgId)
    .is("deleted_at", null)
    .or(filter)
    .order("name")
    .order("id")
    .limit(SEARCH_PICKER_MAX_HITS);
  if (error) return { error: "החיפוש נכשל. נסו שוב." };
  return { hits: data.map((c) => ({ id: c.id, label: c.name?.trim() || "חברה" })) };
}

// ----------------------------------------------------------------------------
// Settings: the categories (owners and admins)
// ----------------------------------------------------------------------------
function refreshSettings(orgId: string) {
  revalidatePath(ticketSettingsPath(orgId));
}

export async function addTicketCategoryAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const parsed = ticketCategorySchema.safeParse(pick(formData, ["name"]));
  if (!parsed.success) return invalid(parsed.error, formData);
  const { error } = await context.supabase.from("ticket_categories").insert({ organization_id: orgId, name: parsed.data.name, position: 100 });
  if (error) {
    if (error.code === "23505") return fail("כבר יש קטגוריה בשם הזה.", { values: formValues(formData) });
    return fail(error.code === "42501" ? CANNOT_SETTINGS : dbErrorMessage(error), { values: formValues(formData) });
  }
  refreshSettings(orgId);
  return ok(undefined, "הקטגוריה נוספה.");
}

export async function renameTicketCategoryAction(orgId: string, categoryId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, categoryId);
  if (!context.ok) return context;
  const parsed = ticketCategorySchema.safeParse(pick(formData, ["name"]));
  if (!parsed.success) return invalid(parsed.error, formData);
  const { data, error } = await context.supabase
    .from("ticket_categories")
    .update({ name: parsed.data.name })
    .eq("organization_id", orgId)
    .eq("id", categoryId)
    .select("id");
  if (error) return fail(error.code === "23505" ? "כבר יש קטגוריה בשם הזה." : dbErrorMessage(error));
  if (data.length === 0) return fail(CANNOT_SETTINGS);
  refreshSettings(orgId);
  return ok(undefined, "נשמר.");
}

export async function setTicketCategoryActiveAction(orgId: string, categoryId: string, active: unknown): Promise<ActionResult> {
  if (!validArg(booleanArg, active)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, categoryId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase
    .from("ticket_categories")
    .update({ is_active: active })
    .eq("organization_id", orgId)
    .eq("id", categoryId)
    .select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(CANNOT_SETTINGS);
  refreshSettings(orgId);
  return ok();
}

export async function deleteTicketCategoryAction(orgId: string, categoryId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, categoryId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("ticket_categories").delete().eq("organization_id", orgId).eq("id", categoryId).select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(CANNOT_SETTINGS);
  refreshSettings(orgId);
  return ok();
}

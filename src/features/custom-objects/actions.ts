"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import type { SearchPickerResult } from "@/components/ui/search-picker";
import { pickerQuery, SEARCH_PICKER_MAX_HITS } from "@/components/ui/search-picker-logic";
import { customFieldsFromForm, customFieldsPatch } from "@/features/custom-fields/server";
import { customFieldOwner } from "@/features/custom-fields/types";
import { actionContext } from "@/lib/action-context";
import { INVALID_ARGS, booleanArg, optionalTextArg, validArg } from "@/lib/action-args";
import { fail, FORM_INVALID, formValues, ok, type ActionResult, type FormState } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { paths } from "@/lib/paths";

import { cleanRecordTitle, cleanTypeName, CUSTOM_OBJECT_NAME_MAX, CUSTOM_OBJECT_TITLE_MAX, isCustomObjectIcon } from "./model";
import { customObjectListPath, customObjectRecordPath } from "./paths";

const uuid = z.uuid();

function text(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

function optionalId(formData: FormData, key: string): string | null | undefined {
  const value = text(formData, key);
  if (value === "") return null;
  return uuid.safeParse(value).success ? value : undefined;
}

function revalidateAll(orgId: string) {
  // types show in settings, in the fields page, in the lists and on the contact and deal cards
  revalidatePath(paths.org(orgId), "layout");
}

/** FLD-13: adds a type, or renames one / changes its icon (owners and admins; the database decides and needs the key). */
export async function saveCustomObjectTypeAction(orgId: string, typeId: string | null, _prev: FormState, formData: FormData): Promise<FormState> {
  if (typeId !== null && !validArg(uuid, typeId)) return fail(INVALID_ARGS);
  const context = typeId ? await actionContext(orgId, typeId) : await actionContext(orgId);
  if (!context.ok) return context;
  const fieldErrors: Record<string, string> = {};
  const singular = cleanTypeName(formData.get("name_singular"));
  const plural = cleanTypeName(formData.get("name_plural"));
  const iconText = text(formData, "icon");
  if (!singular) fieldErrors.name_singular = `כתבו שם ביחיד, עד ${CUSTOM_OBJECT_NAME_MAX} תווים.`;
  if (!plural) fieldErrors.name_plural = `כתבו שם ברבים, עד ${CUSTOM_OBJECT_NAME_MAX} תווים.`;
  if (iconText !== "" && !isCustomObjectIcon(iconText)) fieldErrors.icon = "הסמל שנבחר אינו ברשימה.";
  if (!singular || !plural || Object.keys(fieldErrors).length > 0) return fail(FORM_INVALID, { fieldErrors, values: formValues(formData) });
  const icon = iconText === "" ? null : iconText;
  if (typeId === null) {
    const { count } = await context.supabase.from("custom_object_types").select("id", { count: "exact", head: true }).eq("organization_id", orgId);
    const { error } = await context.supabase
      .from("custom_object_types")
      .insert({ organization_id: orgId, name_singular: singular, name_plural: plural, icon, position: count ?? 0 });
    if (error) {
      if (error.code === "23505") return fail("כבר יש סוג בשם הזה ברבים.", { fieldErrors: { name_plural: "כבר יש סוג בשם הזה." }, values: formValues(formData) });
      return fail(dbErrorMessage(error, "לא הצלחנו להוסיף את הסוג. נסו שוב."), { values: formValues(formData) });
    }
    revalidateAll(orgId);
    return { ok: true, message: "הסוג נוסף. עכשיו אפשר להוסיף לו שדות." };
  }
  const { data, error } = await context.supabase
    .from("custom_object_types")
    .update({ name_singular: singular, name_plural: plural, icon })
    .eq("organization_id", orgId)
    .eq("id", typeId)
    .select("id");
  if (error) {
    if (error.code === "23505") return fail("כבר יש סוג בשם הזה ברבים.", { fieldErrors: { name_plural: "כבר יש סוג בשם הזה." }, values: formValues(formData) });
    return fail(dbErrorMessage(error, "לא הצלחנו לשמור. נסו שוב."), { values: formValues(formData) });
  }
  if (!data || data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidateAll(orgId);
  return { ok: true, message: "נשמר." };
}

/** FLD-13: switches a type on or off (switching off needs no plan key; its records are kept). */
export async function setCustomObjectTypeActiveAction(orgId: string, typeId: string, active: unknown): Promise<ActionResult> {
  if (!validArg(uuid, typeId) || !validArg(booleanArg, active)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, typeId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase
    .from("custom_object_types")
    .update({ is_active: active as boolean })
    .eq("organization_id", orgId)
    .eq("id", typeId)
    .select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לשמור. נסו שוב."));
  if (!data || data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidateAll(orgId);
  return ok();
}

/** FLD-13: removes a type that has no records (its fields go with it; the database refuses a type in use). */
export async function deleteCustomObjectTypeAction(orgId: string, typeId: string): Promise<ActionResult> {
  if (!validArg(uuid, typeId)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, typeId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("custom_object_types").delete().eq("organization_id", orgId).eq("id", typeId).select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו למחוק את הסוג. נסו שוב."));
  if (!data || data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidateAll(orgId);
  return ok();
}

type RecordInput = { title: string; contactId: string | null; dealId: string | null };

function readRecordForm(formData: FormData): { ok: true; input: RecordInput } | { ok: false; state: FormState } {
  const fieldErrors: Record<string, string> = {};
  const title = cleanRecordTitle(formData.get("title"));
  if (!title) fieldErrors.title = `כתבו כותרת, עד ${CUSTOM_OBJECT_TITLE_MAX} תווים בשורה אחת.`;
  const contactId = optionalId(formData, "contact_id");
  const dealId = optionalId(formData, "deal_id");
  if (contactId === undefined) fieldErrors.contact_id = "איש הקשר שנבחר אינו ברשימה.";
  if (dealId === undefined) fieldErrors.deal_id = "העסקה שנבחרה אינה ברשימה.";
  if (!title || contactId === undefined || dealId === undefined) return { ok: false, state: fail(FORM_INVALID, { fieldErrors, values: formValues(formData) }) };
  return { ok: true, input: { title, contactId, dealId } };
}

/** FLD-13: a new record of a type (RLS and the database decide: the key, an active type, the linked contact or deal). */
export async function createCustomObjectRecordAction(orgId: string, typeId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  if (!validArg(uuid, typeId)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, typeId);
  if (!context.ok) return context;
  const read = readRecordForm(formData);
  if (!read.ok) return read.state;
  const custom = await customFieldsFromForm(orgId, customFieldOwner(typeId), formData);
  if (!custom.ok) return custom;
  const { data, error } = await context.supabase
    .from("custom_object_records")
    .insert({
      organization_id: orgId,
      object_type_id: typeId,
      title: read.input.title,
      contact_id: read.input.contactId,
      deal_id: read.input.dealId,
      ...customFieldsPatch(custom.customFields),
    })
    .select("id")
    .single();
  if (error || !data) {
    return fail(error?.code === "42501" ? NOT_FOUND_OR_FORBIDDEN : dbErrorMessage(error, "לא הצלחנו לשמור את הרשומה. נסו שוב."), { values: formValues(formData) });
  }
  revalidateAll(orgId);
  redirect(customObjectRecordPath(orgId, typeId, data.id));
}

/** FLD-13: edits a record (custom values merged into the stored ones, FXD-04). */
export async function updateCustomObjectRecordAction(orgId: string, typeId: string, recordId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  if (!validArg(uuid, typeId) || !validArg(uuid, recordId)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, typeId, recordId);
  if (!context.ok) return context;
  const read = readRecordForm(formData);
  if (!read.ok) return read.state;
  const custom = await customFieldsFromForm(orgId, customFieldOwner(typeId), formData, recordId);
  if (!custom.ok) return custom;
  const { data, error } = await context.supabase
    .from("custom_object_records")
    .update({ title: read.input.title, contact_id: read.input.contactId, deal_id: read.input.dealId, ...customFieldsPatch(custom.customFields) })
    .eq("organization_id", orgId)
    .eq("id", recordId)
    .eq("object_type_id", typeId)
    .select("id");
  if (error) {
    return fail(error.code === "42501" ? NOT_FOUND_OR_FORBIDDEN : dbErrorMessage(error, "לא הצלחנו לשמור. נסו שוב."), { values: formValues(formData) });
  }
  if (!data || data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN, { values: formValues(formData) });
  revalidateAll(orgId);
  return { ok: true, message: "נשמר." };
}

/** FLD-13: removes a record for good (there is no recycle bin for custom objects; the audit log keeps its last state). */
export async function deleteCustomObjectRecordAction(orgId: string, typeId: string, recordId: string): Promise<ActionResult> {
  if (!validArg(uuid, typeId) || !validArg(uuid, recordId)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, typeId, recordId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("custom_object_records").delete().eq("organization_id", orgId).eq("id", recordId).select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו למחוק. נסו שוב."));
  if (!data || data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidateAll(orgId);
  redirect(customObjectListPath(orgId, typeId));
}

/** FLD-13: deals the person reads, by name, for a record's optional deal link. */
export async function searchCustomObjectDealsAction(orgId: string, query: string): Promise<SearchPickerResult> {
  if (!validArg(optionalTextArg(100), query) || typeof query !== "string") return { hits: [] };
  const term = pickerQuery(query);
  if (term === null) return { hits: [] };
  const clean = term.replace(/[%_\\,()"*]/g, " ").trim();
  if (clean === "") return { hits: [] };
  const context = await actionContext(orgId);
  if (!context.ok) return { error: context.message };
  const { data, error } = await context.supabase
    .from("deals")
    .select("id, name")
    .eq("organization_id", orgId)
    .is("deleted_at", null)
    .ilike("name", `%${clean}%`)
    .order("name", { ascending: true })
    .order("id")
    .limit(SEARCH_PICKER_MAX_HITS);
  if (error) return { error: "החיפוש נכשל. נסו שוב." };
  return { hits: data.map((row) => ({ id: row.id, label: row.name })) };
}

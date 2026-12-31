"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { actionContext } from "@/lib/action-context";
import { fail, formValues, invalid, ok, type ActionResult, type FormState } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { pick, requiredText } from "@/lib/validation";

import { columnChoicesSchema } from "@/features/list-columns/columns";
import { productsPath } from "@/features/products/paths";
import { documentsPath } from "@/features/documents/paths";
import { paymentsPath } from "@/features/payments/paths";
import { quotesPath } from "@/features/quotes/paths";
import { RECORD_TYPES } from "@/lib/record-types";

import { cleanFilters, VIEW_FILTER_KEYS, VIEW_OBJECTS, VIEW_SORT_RE, type ViewConfig, type ViewObject } from "./types";

// the list a view belongs to; the product catalog and quotes are not record types (LST-09)
const listPathOf = (orgId: string, objectType: ViewObject) =>
  objectType === "product"
    ? productsPath(orgId)
    : objectType === "quote"
      ? quotesPath(orgId)
      : objectType === "document"
        ? documentsPath(orgId)
        : objectType === "payment"
          ? paymentsPath(orgId)
          : RECORD_TYPES[objectType].list(orgId);


const viewSchema = z
  .object({
    name: requiredText(80, "יש לתת שם לתצוגה.", "השם ארוך מדי (עד 80 תווים)."),
    scope: z.enum(["private", "team", "org"], { error: "יש לבחור למי התצוגה." }),
    team_id: z.string().nullish(),
  })
  .refine((v) => v.scope !== "team" || z.guid().safeParse(v.team_id).success, { path: ["team_id"], error: "יש לבחור צוות." });

const viewNameSchema = z.object({ name: requiredText(80, "יש לתת שם לתצוגה.", "השם ארוך מדי (עד 80 תווים).") });

/** The columns sent with the form (JSON), or null when they are missing or malformed. */
function readColumns(raw: FormDataEntryValue | null) {
  try {
    const parsed = columnChoicesSchema.safeParse(JSON.parse(String(raw ?? "null")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** What the list shows now, as the form sent it: its filters (the known keys only), sort and columns. */
function readConfig(formData: FormData): ViewConfig {
  const filters = cleanFilters(pick(formData, [...VIEW_FILTER_KEYS]));
  const sortRaw = String(formData.get("sort") ?? "");
  return { filters, sort: VIEW_SORT_RE.test(sortRaw) ? sortRaw : null, columns: readColumns(formData.get("columns")) };
}

/**
 * Saves the list's current filters, sort and columns under a name (LST-04): for
 * oneself, for a team (its members, or an admin), or (admins) for everyone.
 */
export async function saveViewAction(orgId: string, objectType: ViewObject, _prev: FormState, formData: FormData): Promise<FormState> {
  if (!VIEW_OBJECTS.includes(objectType)) {
    return fail(NOT_FOUND);
  }
  const context = await actionContext(orgId);
  if (!context.ok) {
    return context;
  }
  const parsed = viewSchema.safeParse(pick(formData, ["name", "scope", "team_id"]));
  if (!parsed.success) {
    return invalid(parsed.error, formData);
  }
  const config = readConfig(formData);

  // the insert policy decides who may share: a team view needs a member of the team or an admin, "org" an admin
  const { error } = await context.supabase.from("saved_views").insert({
    organization_id: orgId,
    object_type: objectType,
    name: parsed.data.name,
    scope: parsed.data.scope,
    team_id: parsed.data.scope === "team" ? (parsed.data.team_id ?? null) : null,
    owner_id: context.user.id,
    config,
  });
  if (error) {
    return fail(dbErrorMessage(error, "לא הצלחנו לשמור את התצוגה. נסו שוב."), { values: formValues(formData) });
  }
  revalidatePath(listPathOf(orgId, objectType));
  return { ok: true, message: "התצוגה נשמרה." };
}

export async function deleteViewAction(orgId: string, objectType: ViewObject, viewId: string): Promise<ActionResult> {
  if (!VIEW_OBJECTS.includes(objectType)) {
    return fail(NOT_FOUND);
  }
  const context = await actionContext(orgId, viewId);
  if (!context.ok) {
    return context;
  }
  const { data, error } = await context.supabase.from("saved_views").delete().eq("organization_id", orgId).eq("id", viewId).select("id");
  if (error) {
    return fail(dbErrorMessage(error));
  }
  if (data.length === 0) {
    return fail(NOT_FOUND_OR_FORBIDDEN);
  }
  revalidatePath(listPathOf(orgId, objectType));
  return ok();
}

/**
 * Puts the list's current filters, sort and columns into an existing view (LST-04). Who may: the view's owner or an
 * admin, in a business that takes changes (the update policy decides; 0 rows back = gone or not permitted). The name,
 * the sharing and the owner stay.
 */
export async function updateViewAction(orgId: string, objectType: ViewObject, viewId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  if (!VIEW_OBJECTS.includes(objectType)) {
    return fail(NOT_FOUND);
  }
  const context = await actionContext(orgId, viewId);
  if (!context.ok) {
    return context;
  }
  const { data, error } = await context.supabase
    .from("saved_views")
    .update({ config: readConfig(formData) })
    .eq("organization_id", orgId)
    .eq("object_type", objectType)
    .eq("id", viewId)
    .select("id");
  if (error) {
    return fail(dbErrorMessage(error, "לא הצלחנו לשמור את התצוגה. נסו שוב."));
  }
  if (data.length === 0) {
    return fail(NOT_FOUND_OR_FORBIDDEN);
  }
  revalidatePath(listPathOf(orgId, objectType));
  return { ok: true, message: "התצוגה נשמרה." };
}

/** A view's new name (LST-04), under the same rule as updateViewAction. */
export async function renameViewAction(orgId: string, objectType: ViewObject, viewId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  if (!VIEW_OBJECTS.includes(objectType)) {
    return fail(NOT_FOUND);
  }
  const context = await actionContext(orgId, viewId);
  if (!context.ok) {
    return context;
  }
  const parsed = viewNameSchema.safeParse(pick(formData, ["name"]));
  if (!parsed.success) {
    return invalid(parsed.error, formData);
  }
  const { data, error } = await context.supabase
    .from("saved_views")
    .update({ name: parsed.data.name })
    .eq("organization_id", orgId)
    .eq("object_type", objectType)
    .eq("id", viewId)
    .select("id");
  if (error) {
    return fail(dbErrorMessage(error), { values: formValues(formData) });
  }
  if (data.length === 0) {
    return fail(NOT_FOUND_OR_FORBIDDEN, { values: formValues(formData) });
  }
  revalidatePath(listPathOf(orgId, objectType));
  return { ok: true, message: "השם נשמר." };
}

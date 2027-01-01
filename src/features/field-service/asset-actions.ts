"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { actionContext } from "@/lib/action-context";
import { fail, formValues, ok, FORM_INVALID, type ActionResult, type FormState } from "@/lib/action-result";
import { isCalendarDate } from "@/lib/calendar-date";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";

import { ASSET_ADDRESS_MAX, ASSET_NAME_MAX, ASSET_NOTES_MAX, ASSET_SERIAL_MAX } from "./model";
import { assetPath, assetsPath } from "./paths";

// FSM-01: every write runs with the person's own session; RLS and the database's guards decide (0 rows, 42501,
// feature:field_service, asset:*). These actions only read the form and name the refusal in Hebrew.

const uuid = z.string().uuid();

function text(formData: FormData, key: string): string {
  const value = formData.get(key);
  return typeof value === "string" ? value.trim() : "";
}

function hasControl(value: string, allowLines = false): boolean {
  return [...value].some((ch) => {
    const code = ch.charCodeAt(0);
    if (allowLines && (code === 10 || code === 13 || code === 9)) return false;
    return code < 32 || code === 127;
  });
}

function optionalId(formData: FormData, key: string): string | null | undefined {
  const value = text(formData, key);
  if (value === "") return null;
  return uuid.safeParse(value).success ? value : undefined;
}

type AssetValues = {
  name: string;
  product_id: string | null;
  serial_number: string | null;
  installed_on: string | null;
  warranty_ends_on: string | null;
  address: string | null;
  notes: string | null;
  contact_id: string | null;
  company_id: string | null;
  deal_id: string | null;
};

function readAsset(formData: FormData): { values: AssetValues } | { fieldErrors: Record<string, string> } {
  const fieldErrors: Record<string, string> = {};
  const name = text(formData, "name");
  if (name === "" || name.length > ASSET_NAME_MAX || hasControl(name)) fieldErrors.name = `כתבו שם עד ${ASSET_NAME_MAX} תווים.`;
  const serial = text(formData, "serial_number");
  if (serial.length > ASSET_SERIAL_MAX || hasControl(serial)) fieldErrors.serial_number = `המספר הסידורי ארוך מדי (עד ${ASSET_SERIAL_MAX} תווים).`;
  const address = text(formData, "address");
  if (address.length > ASSET_ADDRESS_MAX || hasControl(address)) fieldErrors.address = `הכתובת ארוכה מדי (עד ${ASSET_ADDRESS_MAX} תווים).`;
  const notes = text(formData, "notes");
  if (notes.length > ASSET_NOTES_MAX || hasControl(notes, true)) fieldErrors.notes = `ההערות ארוכות מדי (עד ${ASSET_NOTES_MAX} תווים).`;
  const installed = text(formData, "installed_on");
  if (installed !== "" && !isCalendarDate(installed)) fieldErrors.installed_on = "תאריך לא תקין.";
  const warranty = text(formData, "warranty_ends_on");
  if (warranty !== "" && !isCalendarDate(warranty)) fieldErrors.warranty_ends_on = "תאריך לא תקין.";
  else if (warranty !== "" && installed !== "" && isCalendarDate(installed) && warranty < installed) fieldErrors.warranty_ends_on = "סוף האחריות לפני תאריך ההתקנה.";
  const ids = {
    product_id: optionalId(formData, "product_id"),
    contact_id: optionalId(formData, "contact_id"),
    company_id: optionalId(formData, "company_id"),
    deal_id: optionalId(formData, "deal_id"),
  };
  for (const [key, value] of Object.entries(ids)) if (value === undefined) fieldErrors[key] = "הבחירה אינה ברשימה.";
  if (!ids.contact_id && !ids.company_id && ids.contact_id !== undefined && ids.company_id !== undefined) {
    fieldErrors.contact_id = "בחרו איש קשר או חברה.";
  }
  if (Object.keys(fieldErrors).length > 0) return { fieldErrors };
  return {
    values: {
      name,
      product_id: ids.product_id ?? null,
      serial_number: serial || null,
      installed_on: installed || null,
      warranty_ends_on: warranty || null,
      address: address || null,
      notes: notes || null,
      contact_id: ids.contact_id ?? null,
      company_id: ids.company_id ?? null,
      deal_id: ids.deal_id ?? null,
    },
  };
}

function revalidateAssets(orgId: string, assetId?: string) {
  revalidatePath(assetsPath(orgId));
  if (assetId) revalidatePath(assetPath(orgId, assetId));
}

/** FSM-01: a new asset installed at a customer. */
export async function createAssetAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const read = readAsset(formData);
  if ("fieldErrors" in read) return fail(FORM_INVALID, { fieldErrors: read.fieldErrors, values: formValues(formData) });
  const { data, error } = await context.supabase.from("assets").insert({ organization_id: orgId, ...read.values }).select("id").single();
  if (error || !data) {
    return fail(error?.code === "42501" ? NOT_FOUND_OR_FORBIDDEN : dbErrorMessage(error, "לא הצלחנו לשמור את הנכס. נסו שוב."), { values: formValues(formData) });
  }
  revalidateAssets(orgId);
  redirect(assetPath(orgId, data.id));
}

/** FSM-01: the asset's details. */
export async function updateAssetAction(orgId: string, assetId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, assetId);
  if (!context.ok) return context;
  const read = readAsset(formData);
  if ("fieldErrors" in read) return fail(FORM_INVALID, { fieldErrors: read.fieldErrors, values: formValues(formData) });
  const { data, error } = await context.supabase.from("assets").update(read.values).eq("organization_id", orgId).eq("id", assetId).select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לשמור את הנכס. נסו שוב."), { values: formValues(formData) });
  if (!data || data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN, { values: formValues(formData) });
  revalidateAssets(orgId, assetId);
  return ok(undefined, "הנכס נשמר.");
}

/** FSM-01: removes an asset (whoever may edit its customer record). */
export async function deleteAssetAction(orgId: string, assetId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, assetId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("assets").delete().eq("organization_id", orgId).eq("id", assetId).select("id");
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו למחוק את הנכס. נסו שוב."));
  if (!data || data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidateAssets(orgId);
  redirect(assetsPath(orgId));
}

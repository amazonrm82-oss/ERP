"use server";

import { revalidatePath } from "next/cache";

import type { SearchPickerResult } from "@/components/ui/search-picker";
import { actionContext } from "@/lib/action-context";
import { INVALID_ARGS, optionalTextArg, validArg } from "@/lib/action-args";
import { fail, formValues, invalid, ok, type ActionResult, type FormState } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";
import { formatMoney } from "@/lib/format";
import { paths } from "@/lib/paths";
import { textSearchFilter } from "@/lib/search";
import { pick } from "@/lib/validation";

import { CUSTOMER_PRICE_FIELD_NAMES, customerPriceSchema, customerSubjectSchema, type CustomerSubject } from "./schema";

// PL-04: setting and removing a special price, with the user's session; RLS and the table's trigger decide.

const CANNOT = "אין לכם הרשאה לקבוע מחיר מיוחד. קובעים בעלים, מנהלי מערכת ומי שקיבל הרשאה לערוך את הקטלוג.";
const pageOf = (orgId: string, s: CustomerSubject) => (s.kind === "contact" ? paths.contact(orgId, s.id) : paths.company(orgId, s.id));
const writeError = (error: { code?: string; message?: string; hint?: string }) => (error.code === "42501" ? CANNOT : dbErrorMessage(error));

/** Adds a special price, or replaces this customer's special price of the same product. */
export async function setCustomerPriceAction(orgId: string, subject: CustomerSubject, _prev: FormState, formData: FormData): Promise<FormState> {
  if (!validArg(customerSubjectSchema, subject)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, subject.id);
  if (!context.ok) return context;
  const parsed = customerPriceSchema.safeParse(pick(formData, CUSTOMER_PRICE_FIELD_NAMES));
  if (!parsed.success) return invalid(parsed.error, formData);
  const input = parsed.data;
  const values = formValues(formData);
  const column = subject.kind === "contact" ? "contact_id" : "company_id";
  const { data: existing, error: readError } = await context.supabase
    .from("customer_prices")
    .select("id")
    .eq("organization_id", orgId)
    .eq(column, subject.id)
    .eq("product_id", input.product_id)
    .maybeSingle();
  if (readError) return fail(dbErrorMessage(readError), { values });
  const fields = {
    price_agorot: input.price_agorot,
    price_includes_vat: input.price_includes_vat,
    valid_from: input.valid_from,
    valid_to: input.valid_to,
    note: input.note,
  };
  if (existing) {
    const { data, error } = await context.supabase
      .from("customer_prices")
      .update(fields)
      .eq("organization_id", orgId)
      .eq("id", existing.id)
      .select("id");
    if (error) return fail(writeError(error), { values });
    if (data.length === 0) return fail(CANNOT, { values });
  } else {
    const { error } = await context.supabase.from("customer_prices").insert({
      organization_id: orgId,
      product_id: input.product_id,
      contact_id: subject.kind === "contact" ? subject.id : null,
      company_id: subject.kind === "company" ? subject.id : null,
      ...fields,
    });
    if (error) return fail(writeError(error), { values });
  }
  revalidatePath(pageOf(orgId, subject));
  return ok(undefined, existing ? "המחיר המיוחד עודכן." : "המחיר המיוחד נשמר.");
}

export async function removeCustomerPriceAction(orgId: string, subject: CustomerSubject, priceId: string): Promise<ActionResult> {
  if (!validArg(customerSubjectSchema, subject)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, subject.id, priceId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("customer_prices").delete().eq("organization_id", orgId).eq("id", priceId).select("id");
  if (error) return fail(writeError(error));
  if (data.length === 0) return fail(CANNOT);
  revalidatePath(pageOf(orgId, subject));
  return ok();
}

/** Offerable products by name, SKU or barcode, for the special-price form (every member reads the catalog). */
export async function searchCustomerPriceProductsAction(orgId: string, query: unknown): Promise<SearchPickerResult> {
  if (!validArg(optionalTextArg(100), query)) return { hits: [] };
  const context = await actionContext(orgId);
  if (!context.ok) return { error: context.message };
  const filter = textSearchFilter((query ?? "").trim());
  if (!filter) return { hits: [] };
  const { data, error } = await context.supabase
    .from("products")
    .select("id, name, sku, price_agorot, price_includes_vat, vat_kind")
    .eq("organization_id", orgId)
    .eq("is_active", true)
    .is("archived_at", null)
    .or(filter)
    .order("name")
    .order("id")
    .limit(20);
  if (error) return { error: "החיפוש נכשל. נסו שוב." };
  return {
    hits: data.map((row) => ({
      id: row.id,
      label: row.name,
      detail: `${row.sku ? `${row.sku} · ` : ""}${formatMoney(Number(row.price_agorot))}${row.vat_kind === "taxable" ? (row.price_includes_vat ? ' כולל מע"מ' : ' לפני מע"מ') : ""}`,
    })),
  };
}

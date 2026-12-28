"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { pickerQuery, SEARCH_PICKER_MAX_HITS } from "@/components/ui/search-picker-logic";
import type { SearchPickerResult } from "@/components/ui/search-picker";
import { DOCUMENT_FILE_TYPES, FILE_MAX_BYTES, FILES_BUCKET, uploadProblemMessage } from "@/features/files/types";
import { vatRateAt, type VatRate } from "@/features/tax/rates";
import { actionContext } from "@/lib/action-context";
import { INVALID_ARGS, booleanArg, optionalTextArg, validArg } from "@/lib/action-args";
import { fail, formValues, invalid, ok, type ActionResult, type FormState } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN, VAT_BEFORE_TABLE } from "@/lib/errors";
import { serverLog } from "@/lib/log-server";
import { personSearchFilter } from "@/lib/search";
import { pick } from "@/lib/validation";

import { vatPartOf } from "./month";
import { EXPENSE_FIELDS, expenseCategorySchema, expenseSchema, supplierColumns, type ExpenseInput } from "./schema";

// EXP-01: expenses with the user's session (RLS decides: the cost rights, a writable business, the `expenses` key for a new
// or changed expense, linked records the user reads). A receipt goes through the one upload path (a files row with
// expense_id, the object straight to Storage, then confirm_file_upload). Owners and admins manage the categories.

const CANNOT_WRITE = "הוצאות רואים ורושמים בעלים, מנהלי מערכת, מנהלים ומי שקיבל הרשאה לראות עלויות.";
const CANNOT_CATEGORIES = "את קטגוריות ההוצאה מנהלים בעלים ומנהלי מערכת.";
const BOTH_SUPPLIERS = "בחרו ספק אחד: חברה, איש קשר או שם חופשי.";

function refresh(orgId: string) {
  revalidatePath(`/o/${orgId}/expenses`, "layout");
}

/** The VAT part to store: computed from the rate of the expense's day ("included"), none, or as typed. */
async function vatOf(orgId: string, input: ExpenseInput): Promise<{ ok: true; vat: number } | { ok: false; message: string }> {
  if (input.vat_mode === "none") return { ok: true, vat: 0 };
  if (input.vat_mode === "manual") return { ok: true, vat: input.vat };
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("vat_rates").select("effective_from, rate_bp").is("cancelled_at", null).order("effective_from");
  if (error) return { ok: false, message: dbErrorMessage(error) };
  const rates: VatRate[] = data.map((row) => ({ effectiveFrom: row.effective_from, rateBp: row.rate_bp }));
  const rate = vatRateAt(rates, input.spent_on as string);
  if (rate === null) return { ok: false, message: VAT_BEFORE_TABLE };
  return { ok: true, vat: vatPartOf(input.amount, rate) };
}

async function parseExpense(orgId: string, formData: FormData) {
  const parsed = expenseSchema.safeParse(pick(formData, EXPENSE_FIELDS));
  if (!parsed.success) return { ok: false as const, state: invalid(parsed.error, formData) };
  const input = parsed.data;
  if (input.supplier_kind === "company" && !input.supplier_company_id) {
    return { ok: false as const, state: fail("בחרו חברה, או שנו את סוג הספק.", { fieldErrors: { supplier_company_id: "בחרו חברה." }, values: formValues(formData) }) };
  }
  if (input.supplier_kind === "contact" && !input.supplier_contact_id) {
    return { ok: false as const, state: fail("בחרו איש קשר, או שנו את סוג הספק.", { fieldErrors: { supplier_contact_id: "בחרו איש קשר." }, values: formValues(formData) }) };
  }
  const vat = await vatOf(orgId, input);
  if (!vat.ok) return { ok: false as const, state: fail(vat.message, { values: formValues(formData) }) };
  return {
    ok: true as const,
    values: {
      spent_on: input.spent_on as string,
      amount_agorot: input.amount,
      vat_agorot: vat.vat,
      category_id: input.category_id,
      ...supplierColumns(input),
      deal_id: input.deal_id,
      project_id: input.project_id,
      description: input.description,
      reference: input.reference,
    },
  };
}

function writeError(error: { code?: string; message?: string }, formData: FormData) {
  if (error.code === "42501") return fail(CANNOT_WRITE, { values: formValues(formData) });
  if (error.code === "23514" && error.message?.includes("expenses_one_supplier")) return fail(BOTH_SUPPLIERS, { values: formValues(formData) });
  return fail(dbErrorMessage(error, "לא הצלחנו לשמור את ההוצאה. נסו שוב."), { values: formValues(formData) });
}

/** A new expense; the answer carries its id, so the receipt is uploaded right after. */
export async function createExpenseAction(orgId: string, _prev: FormState<{ id: string }>, formData: FormData): Promise<FormState<{ id: string }>> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const parsed = await parseExpense(orgId, formData);
  if (!parsed.ok) return parsed.state;
  const { data, error } = await context.supabase
    .from("expenses")
    .insert({ organization_id: orgId, ...parsed.values })
    .select("id")
    .single();
  if (error) return writeError(error, formData);
  refresh(orgId);
  return ok({ id: data.id }, "ההוצאה נשמרה.");
}

export async function updateExpenseAction(orgId: string, expenseId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, expenseId);
  if (!context.ok) return context;
  const parsed = await parseExpense(orgId, formData);
  if (!parsed.ok) return parsed.state;
  const { data, error } = await context.supabase.from("expenses").update(parsed.values).eq("organization_id", orgId).eq("id", expenseId).select("id");
  if (error) return writeError(error, formData);
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  refresh(orgId);
  return { ok: true, message: "השינוי נשמר." };
}

/** Deletes an expense; its receipts go with it and their objects wait for the nightly cleanup. */
export async function deleteExpenseAction(orgId: string, expenseId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, expenseId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("expenses").delete().eq("organization_id", orgId).eq("id", expenseId).select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(CANNOT_WRITE);
  refresh(orgId);
  return ok();
}

const fileSchema = z.object({
  name: z.string().trim().min(1).max(200),
  size: z.number().int().min(1).max(FILE_MAX_BYTES),
  type: z.string().refine((t) => (DOCUMENT_FILE_TYPES as readonly string[]).includes(t)),
});

/** Step 1 of a receipt's upload: the new row (the database checks the rights, the key, the type and the storage quota). */
export async function prepareExpenseReceiptAction(
  orgId: string,
  expenseId: string,
  file: { name: string; size: number; type: string },
): Promise<{ ok: true; id: string; path: string } | { ok: false; message: string }> {
  const parsed = fileSchema.safeParse(file);
  if (!parsed.success) {
    if (typeof file?.size === "number" && file.size > FILE_MAX_BYTES) return fail(`הקובץ ${file.name} גדול מ-25 MB.`);
    return fail("לקבלה אפשר לצרף רק PDF או תמונה.");
  }
  const context = await actionContext(orgId, expenseId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase
    .from("files")
    .insert({ organization_id: orgId, expense_id: expenseId, name: parsed.data.name, mime_type: parsed.data.type, size_bytes: parsed.data.size })
    .select("id, storage_path")
    .single();
  if (error) return fail(error.code === "42501" ? CANNOT_WRITE : dbErrorMessage(error, "לא הצלחנו להתחיל את ההעלאה."));
  return { ok: true, id: data.id, path: data.storage_path };
}

type Supabase = Extract<Awaited<ReturnType<typeof actionContext>>, { ok: true }>["supabase"];

/** Removes a receipt: its object (when there is one), then its row (the orphan cleanup takes an object left behind). Only an
 * expense's receipt (and of the given expense when known), never another file by id. */
async function dropReceipt(supabase: Supabase, orgId: string, fileId: string, expenseId?: string): Promise<string | null> {
  let read = supabase.from("files").select("storage_path").eq("organization_id", orgId).eq("id", fileId).not("expense_id", "is", null);
  if (expenseId) read = read.eq("expense_id", expenseId);
  const { data: row, error: readError } = await read.maybeSingle();
  if (readError) return dbErrorMessage(readError);
  if (!row) return CANNOT_WRITE;
  // a writer who is not the uploader (and not an owner or admin) may not remove the object; the row's delete below queues
  // it for the nightly orphan cleanup (as LIB-01)
  const { error: removeError } = await supabase.storage.from(FILES_BUCKET).remove([row.storage_path]);
  if (removeError) await serverLog("error", "expenses.receipt_object_remove_failed", { org_id: orgId, file_id: fileId });
  let remove = supabase.from("files").delete().eq("organization_id", orgId).eq("id", fileId).not("expense_id", "is", null);
  if (expenseId) remove = remove.eq("expense_id", expenseId);
  const { data, error } = await remove.select("id");
  if (error) return dbErrorMessage(error);
  return data.length === 0 ? CANNOT_WRITE : null;
}

/** Step 2: the upload is done (or failed, and the row goes away); the database reads what Storage really holds. */
export async function finishExpenseReceiptAction(orgId: string, fileId: string, uploaded: boolean): Promise<ActionResult> {
  if (!validArg(booleanArg, uploaded)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, fileId);
  if (!context.ok) return context;
  if (!uploaded) {
    const problem = await dropReceipt(context.supabase, orgId, fileId);
    refresh(orgId);
    return problem ? fail(problem) : ok();
  }
  const { data: verdict, error } = await context.supabase.rpc("confirm_file_upload", { p_org: orgId, p_file: fileId });
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לסיים את ההעלאה. נסו שוב."));
  const answer = (verdict ?? {}) as { ok?: boolean; reason?: string };
  if (answer.ok !== true) {
    const problem = await dropReceipt(context.supabase, orgId, fileId);
    refresh(orgId);
    return fail(problem ? `${uploadProblemMessage(answer.reason)} ${problem}` : uploadProblemMessage(answer.reason));
  }
  refresh(orgId);
  return ok();
}

/** Removes one receipt of an expense (any expense writer). */
export async function removeExpenseReceiptAction(orgId: string, fileId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, fileId);
  if (!context.ok) return context;
  const problem = await dropReceipt(context.supabase, orgId, fileId);
  refresh(orgId);
  return problem ? fail(problem) : ok();
}

/** The deal of an expense: live deals whose name holds the query, read with the user's session (RLS decides). */
export async function searchExpenseDealsAction(orgId: string, query: string): Promise<SearchPickerResult> {
  if (!validArg(optionalTextArg(100), query) || typeof query !== "string") return { hits: [] };
  const term = pickerQuery(query);
  if (term === null) return { hits: [] };
  const filter = personSearchFilter(term);
  if (!filter) return { hits: [] };
  const context = await actionContext(orgId);
  if (!context.ok) return { error: context.message };
  const { data, error } = await context.supabase
    .from("deals")
    .select("id, name")
    .eq("organization_id", orgId)
    .is("deleted_at", null)
    .or(filter)
    .order("name", { ascending: true })
    .order("id")
    .limit(SEARCH_PICKER_MAX_HITS);
  if (error) return { error: "החיפוש נכשל. נסו שוב." };
  return { hits: data.map((row) => ({ id: row.id, label: row.name })) };
}

/** PRJ-06: projects the person reads, by name, for an expense's optional project link. */
export async function searchExpenseProjectsAction(orgId: string, query: string): Promise<SearchPickerResult> {
  if (!validArg(optionalTextArg(100), query) || typeof query !== "string") return { hits: [] };
  const term = pickerQuery(query);
  if (term === null) return { hits: [] };
  const clean = term.replace(/[%_\\,()"*]/g, " ").trim();
  if (clean === "") return { hits: [] };
  const context = await actionContext(orgId);
  if (!context.ok) return { error: context.message };
  const { data, error } = await context.supabase
    .from("projects")
    .select("id, name")
    .eq("organization_id", orgId)
    .ilike("name", `%${clean}%`)
    .order("name", { ascending: true })
    .order("id")
    .limit(SEARCH_PICKER_MAX_HITS);
  if (error) return { error: "החיפוש נכשל. נסו שוב." };
  return { hits: data.map((row) => ({ id: row.id, label: row.name })) };
}

/** A new category (owners and admins). */
export async function addExpenseCategoryAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const parsed = expenseCategorySchema.safeParse(pick(formData, ["name"]));
  if (!parsed.success) return invalid(parsed.error, formData);
  const { count, error: countError } = await context.supabase.from("expense_categories").select("id", { count: "exact", head: true }).eq("organization_id", orgId);
  if (countError) return fail(dbErrorMessage(countError));
  const { error } = await context.supabase
    .from("expense_categories")
    .insert({ organization_id: orgId, name: parsed.data.name, position: count ?? 0 })
    .select("id")
    .single();
  if (error) {
    if (error.code === "23505") return fail("כבר יש קטגוריה בשם הזה.", { values: formValues(formData) });
    return fail(error.code === "42501" ? CANNOT_CATEGORIES : dbErrorMessage(error, "לא הצלחנו לשמור את הקטגוריה."), { values: formValues(formData) });
  }
  refresh(orgId);
  return { ok: true, message: "הקטגוריה נוספה." };
}

/** Renames a category. */
export async function renameExpenseCategoryAction(orgId: string, categoryId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, categoryId);
  if (!context.ok) return context;
  const parsed = expenseCategorySchema.safeParse(pick(formData, ["name"]));
  if (!parsed.success) return invalid(parsed.error, formData);
  const { data, error } = await context.supabase.from("expense_categories").update({ name: parsed.data.name }).eq("organization_id", orgId).eq("id", categoryId).select("id");
  if (error) {
    if (error.code === "23505") return fail("כבר יש קטגוריה בשם הזה.", { values: formValues(formData) });
    return fail(dbErrorMessage(error, "לא הצלחנו לשמור את הקטגוריה."), { values: formValues(formData) });
  }
  if (data.length === 0) return fail(CANNOT_CATEGORIES);
  refresh(orgId);
  return { ok: true, message: "השם נשמר." };
}

/** Switches a category off (kept on its expenses, no longer offered) or back on. */
export async function setExpenseCategoryActiveAction(orgId: string, categoryId: string, active: boolean): Promise<ActionResult> {
  if (!validArg(booleanArg, active)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, categoryId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("expense_categories").update({ is_active: active }).eq("organization_id", orgId).eq("id", categoryId).select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(CANNOT_CATEGORIES);
  refresh(orgId);
  return ok();
}

/** Deletes a category; its expenses stay, without a category. */
export async function deleteExpenseCategoryAction(orgId: string, categoryId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, categoryId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("expense_categories").delete().eq("organization_id", orgId).eq("id", categoryId).select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(CANNOT_CATEGORIES);
  refresh(orgId);
  return ok();
}

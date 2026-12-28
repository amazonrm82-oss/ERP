import "server-only";

import { must } from "@/lib/db-read";
import { readAllPages, readAllPagesByIds } from "@/lib/paged-read";
import { createClient } from "@/lib/supabase/server";

import { monthBounds } from "./month";

// EXP-01: expenses read with the user's session (RLS: the cost rights). Lookups (category, supplier, deal, receipts) are
// read separately and joined here, as everywhere in the app.

export type ExpenseCategory = { id: string; name: string; isActive: boolean; position: number };

export type ExpenseReceipt = { id: string; name: string; mimeType: string; sizeBytes: number; waiting: boolean };

export type Expense = {
  id: string;
  spentOn: string;
  categoryId: string | null;
  categoryName: string | null;
  supplierKind: "company" | "contact" | "name";
  supplierCompanyId: string | null;
  supplierContactId: string | null;
  // the linked record's name (null when it is not readable or gone), else the free name
  supplierLabel: string | null;
  amountAgorot: number;
  vatAgorot: number;
  description: string | null;
  reference: string | null;
  dealId: string | null;
  dealName: string | null;
  // PRJ-06: the project it belongs to (the name only when the person reads it)
  projectId: string | null;
  projectName: string | null;
  receipts: ExpenseReceipt[];
  createdBy: string | null;
};

type Row = {
  id: string;
  spent_on: string;
  category_id: string | null;
  supplier_company_id: string | null;
  supplier_contact_id: string | null;
  supplier_name: string | null;
  amount_agorot: number;
  vat_agorot: number;
  description: string | null;
  reference: string | null;
  deal_id: string | null;
  project_id: string | null;
  created_by: string | null;
};

const EXPENSE_COLUMNS =
  "id, spent_on, category_id, supplier_company_id, supplier_contact_id, supplier_name, amount_agorot, vat_agorot, description, reference, deal_id, project_id, created_by";

export async function listExpenseCategories(orgId: string): Promise<ExpenseCategory[]> {
  const supabase = await createClient();
  const rows = must(
    await supabase.from("expense_categories").select("id, name, is_active, position").eq("organization_id", orgId).order("position").order("name"),
    "expense categories",
  );
  return rows.map((row) => ({ id: row.id, name: row.name, isActive: row.is_active, position: row.position }));
}

async function namesById(orgId: string, table: "companies" | "contacts" | "deals" | "projects", ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const supabase = await createClient();
  // contacts carry their name in full_name (a generated column); companies and deals in name
  const read = async (chunk: string[], from: number, to: number): Promise<{ id: string; name: string | null }[]> => {
    if (table === "contacts") {
      const rows = must(await supabase.from("contacts").select("id, full_name").eq("organization_id", orgId).in("id", chunk).order("id").range(from, to), table);
      return rows.map((row) => ({ id: row.id, name: row.full_name }));
    }
    if (table === "companies") {
      return must(await supabase.from("companies").select("id, name").eq("organization_id", orgId).in("id", chunk).order("id").range(from, to), table);
    }
    if (table === "projects") {
      return must(await supabase.from("projects").select("id, name").eq("organization_id", orgId).in("id", chunk).order("id").range(from, to), table);
    }
    return must(await supabase.from("deals").select("id, name").eq("organization_id", orgId).in("id", chunk).order("id").range(from, to), table);
  };
  const rows = await readAllPagesByIds(unique, read);
  return new Map(rows.flatMap((row) => (row.name ? [[row.id, row.name] as [string, string]] : [])));
}

async function receiptsOf(orgId: string, ids: string[]): Promise<Map<string, ExpenseReceipt[]>> {
  const out = new Map<string, ExpenseReceipt[]>();
  if (ids.length === 0) return out;
  const supabase = await createClient();
  const rows = await readAllPagesByIds<{ id: string; expense_id: string | null; name: string; mime_type: string; size_bytes: number; unconfirmed_since: string | null }>(
    ids,
    async (chunk, from, to) =>
      must(
        await supabase
          .from("files")
          .select("id, expense_id, name, mime_type, size_bytes, unconfirmed_since")
          .eq("organization_id", orgId)
          .in("expense_id", chunk)
          .order("created_at")
          .order("id")
          .range(from, to),
        "expense receipts",
      ),
  );
  for (const row of rows) {
    if (!row.expense_id) continue;
    const list = out.get(row.expense_id) ?? [];
    list.push({ id: row.id, name: row.name, mimeType: row.mime_type, sizeBytes: row.size_bytes, waiting: row.unconfirmed_since !== null });
    out.set(row.expense_id, list);
  }
  return out;
}

async function shape(orgId: string, rows: Row[], categories: ExpenseCategory[]): Promise<Expense[]> {
  const [companies, contacts, deals, projects, receipts] = await Promise.all([
    namesById(orgId, "companies", rows.flatMap((r) => (r.supplier_company_id ? [r.supplier_company_id] : []))),
    namesById(orgId, "contacts", rows.flatMap((r) => (r.supplier_contact_id ? [r.supplier_contact_id] : []))),
    namesById(orgId, "deals", rows.flatMap((r) => (r.deal_id ? [r.deal_id] : []))),
    namesById(orgId, "projects", rows.flatMap((r) => (r.project_id ? [r.project_id] : []))),
    receiptsOf(orgId, rows.map((r) => r.id)),
  ]);
  const categoryName = new Map(categories.map((c) => [c.id, c.name]));
  return rows.map((row) => {
    const supplierKind = row.supplier_company_id ? "company" : row.supplier_contact_id ? "contact" : "name";
    return {
      id: row.id,
      spentOn: row.spent_on,
      categoryId: row.category_id,
      categoryName: row.category_id ? (categoryName.get(row.category_id) ?? null) : null,
      supplierKind,
      supplierCompanyId: row.supplier_company_id,
      supplierContactId: row.supplier_contact_id,
      supplierLabel:
        supplierKind === "company"
          ? (companies.get(row.supplier_company_id as string) ?? null)
          : supplierKind === "contact"
            ? (contacts.get(row.supplier_contact_id as string) ?? null)
            : row.supplier_name,
      amountAgorot: row.amount_agorot,
      vatAgorot: row.vat_agorot,
      description: row.description,
      reference: row.reference,
      dealId: row.deal_id,
      dealName: row.deal_id ? (deals.get(row.deal_id) ?? null) : null,
      projectId: row.project_id,
      projectName: row.project_id ? (projects.get(row.project_id) ?? null) : null,
      receipts: receipts.get(row.id) ?? [],
      createdBy: row.created_by,
    };
  });
}

const MAX_MONTH_ROWS = 20_000;

/** EXP-01 / EXP-03: the expenses of one month, newest first (complete = false when the month holds more than the cap). */
export async function listMonthExpenses(orgId: string, month: string, categories?: ExpenseCategory[]): Promise<{ expenses: Expense[]; complete: boolean }> {
  const supabase = await createClient();
  const { from, to } = monthBounds(month);
  const { rows, complete } = await readAllPages<Row>(
    async (start, end) =>
      must(
        await supabase
          .from("expenses")
          .select(EXPENSE_COLUMNS)
          .eq("organization_id", orgId)
          .gte("spent_on", from)
          .lt("spent_on", to)
          .order("spent_on", { ascending: false })
          .order("created_at", { ascending: false })
          // rows made in one transaction share created_at; the larger amount first keeps the order stable
          .order("amount_agorot", { ascending: false })
          .order("id")
          .range(start, end),
        "expenses",
      ),
    { limit: MAX_MONTH_ROWS },
  );
  return { expenses: await shape(orgId, rows, categories ?? (await listExpenseCategories(orgId))), complete };
}

/** EXP-02: the expenses recorded on one deal (the deal card), newest first, at most 200. */
export async function listDealExpenses(orgId: string, dealId: string): Promise<Expense[]> {
  const supabase = await createClient();
  const rows = must(
    await supabase
      .from("expenses")
      .select(EXPENSE_COLUMNS)
      .eq("organization_id", orgId)
      .eq("deal_id", dealId)
      .order("spent_on", { ascending: false })
      .order("id")
      .limit(200),
    "deal expenses",
  );
  return shape(orgId, rows, await listExpenseCategories(orgId));
}

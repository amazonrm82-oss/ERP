import "server-only";

import { listFieldDefinitions } from "@/features/custom-fields/queries";
import type { FieldDefinition } from "@/features/custom-fields/types";
import { moneyColumnsMode } from "@/features/allocations/queries";
import { debtColumnsMode } from "@/features/balances/queries";
import { customerColumnsEnabled } from "@/features/customer-status/queries";
import { requestedProductEnabled } from "@/features/requested-product/queries";
import { createClient } from "@/lib/supabase/server";

import { catalogFor, CREDIT_COLUMN, DEBT_COLUMNS, resolveColumns, type CatalogColumn, type ColumnChoice, type ListObject } from "./columns";

// `unsortable`: columns shown but never sorted by (PAY-03 / BAL-02 for a payment recorder who is not an owner or admin:
// worked out for the rows on screen only)
export type ListColumns = { catalog: CatalogColumn[]; columns: ColumnChoice[]; fields: FieldDefinition[]; saved: boolean; unsortable: string[] };

/** The signed-in user's columns for a list, with everything the list can show. */
export async function getListColumns(orgId: string, object: ListObject): Promise<ListColumns> {
  const supabase = await createClient();
  const [fields, { data }, products, money, debt, customer] = await Promise.all([
    // tasks, products, quotes, documents and payments have no custom fields
    object === "task" || object === "product" || object === "quote" || object === "document" || object === "payment" ? Promise.resolve([]) : listFieldDefinitions(orgId, object),
    supabase.from("list_preferences").select("columns").eq("organization_id", orgId).eq("object_type", object).maybeSingle(),
    // LEAD-04: the leads' product column only with the product catalog
    object === "lead" ? requestedProductEnabled(orgId) : Promise.resolve(false),
    // PAY-03: the credit column only where the business sees money
    object === "contact" || object === "company" ? moneyColumnsMode(orgId) : Promise.resolve(false as const),
    // BAL-02: the debt columns only where the business sees balances
    object === "contact" || object === "company" ? debtColumnsMode(orgId) : Promise.resolve(false as const),
    // CON-11: the customer status and value columns for owners and admins
    object === "contact" || object === "company" ? customerColumnsEnabled(orgId) : Promise.resolve(false),
  ]);
  const catalog = catalogFor(object, fields, { products, money: money !== false, debt: debt !== false, customer });
  const unsortable = [...(money === "page" ? [CREDIT_COLUMN] : []), ...(debt === "page" ? DEBT_COLUMNS : [])];
  return { catalog, columns: resolveColumns(object, data?.columns ?? null, catalog), fields, saved: Boolean(data), unsortable };
}

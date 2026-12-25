import "server-only";

import { cache } from "react";

import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { parseMoneyColumns, type MoneyColumnRows } from "./money-columns";

// The list columns' modes: owners and admins read the server-kept totals (sortable and filterable over the whole list);
// a payment recorder who is not an owner or admin reads public.customer_money_columns for the rows on screen only.
export type MoneyColumnsMode = "kept" | "page" | false;

const readPage = cache(async (orgId: string, kind: "contact" | "company", key: string): Promise<MoneyColumnRows> => {
  const ids = key ? key.split(",") : [];
  const result: MoneyColumnRows = new Map();
  if (ids.length === 0) return result;
  const supabase = await createClient();
  for (let i = 0; i < ids.length; i += 200) {
    const raw = must(await supabase.rpc("customer_money_columns", { p_org: orgId, p_kind: kind, p_ids: ids.slice(i, i + 200) }), "money columns");
    for (const [id, row] of parseMoneyColumns(raw)) result.set(id, row);
  }
  return result;
});

/**
 * PAY-03 / BAL-02 for a recorder: each row's credit and debt as the person's own cards answer them (one read per request
 * shared by the credit and the debt columns).
 */
export function getMoneyColumnRows(orgId: string, table: "contacts" | "companies", ids: string[]): Promise<MoneyColumnRows> {
  return readPage(orgId, table === "contacts" ? "contact" : "company", ids.join(","));
}

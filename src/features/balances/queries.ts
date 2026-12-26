import "server-only";

import { cache } from "react";

import { canRecordPayments } from "@/features/permissions/keys";
import { getMyPermissions } from "@/features/permissions/queries";
import { orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { errorCode, must } from "@/lib/db-read";
import { serverLog } from "@/lib/log-server";
import { createClient } from "@/lib/supabase/server";

import { parseDebtSummary, type DebtNumbers, type DebtSummary } from "./debt";
import { parseGroupBalance, type GroupBalance } from "./group";
import { parseLedger, type Ledger } from "./ledger";
import { debtCell } from "./money-columns";
import { getMoneyColumnRows, type MoneyColumnsMode } from "./money-columns-server";

/** BAL-01: the ledger needs the `balances` key and the money it shows (`documents`, `payments`). */
export const ledgerInPlan = cache(async (orgId: string): Promise<boolean> => {
  const [balances, documents, payments] = await Promise.all([orgHasFeature(orgId, "balances"), orgHasFeature(orgId, "documents"), orgHasFeature(orgId, "payments")]);
  return balances && documents && payments;
});

/** The customer's ledger for a contact or a company, read with the user's session (RLS decides the lines). */
export async function getLedger(orgId: string, where: { contact: string | null; company: string | null }, period: { from: string; to: string }): Promise<Ledger> {
  const supabase = await createClient();
  const raw = must(
    await supabase.rpc("customer_ledger", { p_org: orgId, p_contact: where.contact, p_company: where.company, p_from: period.from, p_to: period.to }),
    "customer ledger",
  );
  return parseLedger(raw);
}

/**
 * BAL-02: the customer's open and overdue debt for the card, read with the user's session (BAL-01's rights and partial
 * rule in the database). Memoized per request: the top of the page and the ledger card share one read.
 */
export const getDebtSummary = cache(async (orgId: string, contact: string | null, company: string | null): Promise<DebtSummary> => {
  const supabase = await createClient();
  const raw = must(await supabase.rpc("customer_debt_summary", { p_org: orgId, p_contact: contact, p_company: company }), "customer debt");
  return parseDebtSummary(raw);
});

/**
 * BAL-03: whether the user may see balances at all (the aging report): BAL-01's rule (owners, admins and managers by role,
 * or the record_payments permission; the database's app.can_record_payments) with the ledger's three keys.
 */
export const seesBalances = cache(async (orgId: string): Promise<boolean> => {
  const [inPlan, context, granted] = await Promise.all([ledgerInPlan(orgId), getOrgContext(orgId), getMyPermissions(orgId)]);
  return inPlan && canRecordPayments(context.role, granted);
});

/**
 * BAL-02: how the contacts' and companies' lists offer the debt columns: owners and admins of a business with the ledger's
 * three keys read the server-kept totals ("kept": shown, sortable and filterable); any other payment recorder (managers by
 * role, the record_payments permission) reads the rows on screen through public.customer_money_columns ("page": shown,
 * never sorted or filtered, since a sort or filter reads every row); anyone else is offered nothing.
 */
export const debtColumnsMode = cache(async (orgId: string): Promise<MoneyColumnsMode> => {
  const [inPlan, context, granted] = await Promise.all([ledgerInPlan(orgId), getOrgContext(orgId), getMyPermissions(orgId)]);
  if (!inPlan) return false;
  if (context.role === "owner" || context.role === "admin") return "kept";
  return canRecordPayments(context.role, granted) ? "page" : false;
});

/** BAL-02: whether the debt columns may be sorted and filtered (the kept totals: owners and admins). */
export const debtColumnsEnabled = cache(async (orgId: string): Promise<boolean> => (await debtColumnsMode(orgId)) === "kept");

/**
 * BAL-02: the debt columns' values for one page of contacts or companies: the server-kept totals for owners and admins,
 * else each customer's own card answer ("partial" when the person does not read every row of the customer).
 */
export async function getDebtNumbers(orgId: string, table: "contacts" | "companies", ids: string[]): Promise<Map<string, DebtNumbers | "partial">> {
  const result = new Map<string, DebtNumbers | "partial">();
  if (ids.length === 0) return result;
  const mode = await debtColumnsMode(orgId);
  if (mode === false) return result;
  if (mode === "page") {
    for (const [id, row] of await getMoneyColumnRows(orgId, table, ids)) {
      const cell = debtCell(row);
      if (cell !== undefined) result.set(id, cell);
    }
    return result;
  }
  const supabase = await createClient();
  for (let i = 0; i < ids.length; i += 200) {
    const rows = must(
      await supabase.from(table).select("id, debt_balance, overdue_debt").eq("organization_id", orgId).in("id", ids.slice(i, i + 200)),
      "debt balance",
    );
    for (const row of rows as unknown as Array<{ id: string; debt_balance: number | string | null; overdue_debt: number | string | null }>) {
      if (row.debt_balance !== null) result.set(row.id, { open: Number(row.debt_balance), overdue: Number(row.overdue_debt ?? 0) });
    }
  }
  return result;
}

/**
 * BAL-05: a company group's combined balance (the company and every company under it), read with the user's session
 * (BAL-01's rights and partial rule and the `group_balance` key in the database). Any failure (a statement timeout
 * included) hides the card with one redacted log line; it never breaks the company page.
 */
export async function getGroupBalance(orgId: string, companyId: string): Promise<GroupBalance | null> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("company_group_balance", { p_org: orgId, p_company: companyId });
    if (error) {
      await serverLog("error", "group_balance.read_failed", { org_id: orgId, code: errorCode(error) });
      return null;
    }
    return parseGroupBalance(data);
  } catch {
    await serverLog("error", "group_balance.read_failed", { org_id: orgId, code: "malformed" });
    return null;
  }
}

import "server-only";

import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { dealProfitSchema, profitReportSchema, type DealProfit, type ProfitReport } from "./profit";

/** EXP-02: one deal's revenue, product costs, direct expenses and profit, with the user's session (invoker: RLS decides). */
export async function getDealProfit(orgId: string, dealId: string): Promise<DealProfit> {
  const supabase = await createClient();
  const data = must(await supabase.rpc("deal_profitability", { p_org: orgId, p_deal: dealId }), "deal_profitability");
  return dealProfitSchema.parse(data);
}

/** EXP-02: the won deals of a period, the least profitable first (at most 200 rows; totals over up to 500 deals). */
export async function getProfitReport(orgId: string, from: string, to: string): Promise<ProfitReport> {
  const supabase = await createClient();
  const data = must(await supabase.rpc("deal_profit_report", { p_org: orgId, p_from: from, p_to: to }), "deal_profit_report");
  return profitReportSchema.parse(data);
}

import "server-only";

import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { billingProviderCode } from "./providers/select";
import { parseBillingSummary, type BillingSummary } from "./summary";

/** BIL-02..BIL-07: the billing screen for owners and admins (null for anyone else, or an answer of another shape). */
export async function getBillingSummary(orgId: string): Promise<{ summary: BillingSummary; providerReady: boolean } | null> {
  const supabase = await createClient();
  const summary = parseBillingSummary(must(await supabase.rpc("billing_summary", { p_org: orgId }), "billing summary"));
  return summary ? { summary, providerReady: billingProviderCode() !== null } : null;
}

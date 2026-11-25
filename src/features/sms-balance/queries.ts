import "server-only";

import { must } from "@/lib/db-read";
import { serverLog } from "@/lib/log-server";
import { createClient } from "@/lib/supabase/server";

import { parseSmsBalance, type SmsBalance } from "./packs";
import { parseSmsPackQuote, SMS_PACK_SIZES, type SmsPackOffer } from "./purchase";

/** SMS-06: the business's SMS balance and its last movements, for owners and admins (null for anyone else). */
export async function getSmsBalance(orgId: string): Promise<SmsBalance | null> {
  const supabase = await createClient();
  return parseSmsBalance(must(await supabase.rpc("sms_balance_summary", { p_org: orgId }), "sms balance"));
}

/** SMS-06: the balance as platform staff see it (the admin's organization card). */
export async function getPlatformSmsBalance(orgId: string): Promise<SmsBalance | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_sms_balance", { p_org: orgId });
  if (error) return null;
  return parseSmsBalance(data);
}

/**
 * SMS-04 / BIL-13 (owner (510) א): each pack's price with VAT as the database computes it (owners and admins). A quote that
 * fails is left out (its buy button is not shown) and logged once, redacted; it never breaks the plan page.
 */
export async function getSmsPackOffers(orgId: string): Promise<SmsPackOffer[]> {
  const supabase = await createClient();
  const answers = await Promise.all(
    SMS_PACK_SIZES.map(async (pack) => {
      const { data, error } = await supabase.rpc("billing_sms_pack_quote", { p_org: orgId, p_pack: pack });
      return error ? { failed: error.code ?? "unknown" } : parseSmsPackQuote(pack, data);
    }),
  );
  const failed = answers.find((a): a is { failed: string } => a !== null && "failed" in a);
  if (failed) await serverLog("warn", "sms_pack.quote_failed", { org_id: orgId, code: failed.failed });
  return answers.filter((a): a is SmsPackOffer => a !== null && !("failed" in a));
}

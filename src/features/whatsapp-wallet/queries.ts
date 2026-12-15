import "server-only";

import { must } from "@/lib/db-read";
import { serverLog } from "@/lib/log-server";
import { createClient } from "@/lib/supabase/server";

import { parsePlatformWhatsAppPrices, type PlatformWhatsAppPrices } from "./platform";
import { parseWhatsAppPackQuote, type WhatsAppPackOffer } from "./purchase";
import { parseWhatsAppWallet, type WhatsAppWallet } from "./wallet";

/** WA-06: the business's WhatsApp wallet, this month's use and its last movements, for owners and admins (null for anyone else). */
export async function getWhatsAppWallet(orgId: string): Promise<WhatsAppWallet | null> {
  const supabase = await createClient();
  return parseWhatsAppWallet(must(await supabase.rpc("whatsapp_balance_summary", { p_org: orgId }), "whatsapp wallet"));
}

/** WA-06: the wallet as platform staff see it (the admin's organization card). */
export async function getPlatformWhatsAppWallet(orgId: string): Promise<WhatsAppWallet | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_whatsapp_balance", { p_org: orgId });
  if (error) return null;
  return parseWhatsAppWallet(data);
}

/** WA-06: each pack's price with VAT as the database computes it (owners and admins); a failed quote is left out and logged once. */
export async function getWhatsAppPackOffers(orgId: string, packs: number[]): Promise<WhatsAppPackOffer[]> {
  const supabase = await createClient();
  const answers = await Promise.all(
    packs.map(async (amount) => {
      const { data, error } = await supabase.rpc("billing_whatsapp_pack_quote", { p_org: orgId, p_amount: amount });
      return error ? { failed: error.code ?? "unknown" } : parseWhatsAppPackQuote(amount, data);
    }),
  );
  const failed = answers.find((a): a is { failed: string } => a !== null && "failed" in a);
  if (failed) await serverLog("warn", "whatsapp_pack.quote_failed", { org_id: orgId, code: failed.failed });
  return answers.filter((a): a is WhatsAppPackOffer => a !== null && !("failed" in a));
}

/** WA-06: Meta's cost and the customer's price per category, and the load amounts (platform staff); null when it cannot be read. */
export async function getPlatformWhatsAppPrices(): Promise<PlatformWhatsAppPrices | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_whatsapp_prices");
  if (error) return null;
  return parsePlatformWhatsAppPrices(data);
}

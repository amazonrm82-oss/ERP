import "server-only";

import { serverLog } from "@/lib/log-server";
import { createClient } from "@/lib/supabase/server";

import { parseAiPackQuote, parseAiPacks, parsePlatformAiPacks, type AiPackOffer, type AiPacks, type PlatformAiPack } from "./packs";

/** BIL-13: the packs on sale and the bought balance (owners and admins); null for anyone else or when it cannot be read. */
export async function getAiPacks(orgId: string): Promise<AiPacks | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("billing_ai_packs", { p_org: orgId });
  if (error) {
    await serverLog("warn", "ai_packs.read_failed", { org_id: orgId, code: error.code ?? "unknown" });
    return null;
  }
  return parseAiPacks(data);
}

/** BIL-13: each pack's price with VAT as the database computes it; a failed quote is left out and logged once. */
export async function getAiPackOffers(orgId: string, packs: AiPacks): Promise<AiPackOffer[]> {
  const supabase = await createClient();
  const answers = await Promise.all(
    packs.packs.map(async ({ credits }) => {
      const { data, error } = await supabase.rpc("billing_ai_pack_quote", { p_org: orgId, p_credits: credits });
      return error ? { failed: error.code ?? "unknown" } : parseAiPackQuote(credits, data);
    }),
  );
  const failed = answers.find((a): a is { failed: string } => a !== null && "failed" in a);
  if (failed) await serverLog("warn", "ai_pack.quote_failed", { org_id: orgId, code: failed.failed });
  return answers.filter((a): a is AiPackOffer => a !== null && !("failed" in a));
}

/** BIL-13: every size and price (platform staff); null when it cannot be read. */
export async function getPlatformAiPacks(): Promise<PlatformAiPack[] | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_ai_pack_prices");
  if (error) return null;
  return parsePlatformAiPacks(data);
}

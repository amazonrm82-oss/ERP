import "server-only";

import { serverLog } from "@/lib/log-server";
import { createClient } from "@/lib/supabase/server";

import {
  parsePlatformStorageAddons,
  parseStorageAddonQuote,
  parseStorageAddons,
  type PlatformStorageAddon,
  type StorageAddonOffer,
  type StorageAddons,
} from "./addons";

/** BIL-13 storage add-ons: the sizes on sale, the add-on in force and the storage figures (owners and admins); null otherwise. */
export async function getStorageAddons(orgId: string): Promise<StorageAddons | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("billing_storage_addons", { p_org: orgId });
  if (error) {
    await serverLog("warn", "storage_addons.read_failed", { org_id: orgId, code: error.code ?? "unknown" });
    return null;
  }
  return parseStorageAddons(data);
}

/** BIL-13 storage add-ons: what choosing each size on sale does and costs now, as the database computes it. */
export async function getStorageAddonOffers(orgId: string, addons: StorageAddons): Promise<StorageAddonOffer[]> {
  const supabase = await createClient();
  const answers = await Promise.all(
    addons.sizes.map(async ({ gb }) => {
      const { data, error } = await supabase.rpc("billing_storage_addon_quote", { p_org: orgId, p_gb: gb });
      return error ? { failed: error.code ?? "unknown" } : parseStorageAddonQuote(gb, data);
    }),
  );
  const failed = answers.find((a): a is { failed: string } => a !== null && "failed" in a);
  if (failed) await serverLog("warn", "storage_addon.quote_failed", { org_id: orgId, code: failed.failed });
  return answers.filter((a): a is StorageAddonOffer => a !== null && !("failed" in a));
}

/** BIL-13 storage add-ons: every size and price (platform staff); null when it cannot be read. */
export async function getPlatformStorageAddons(): Promise<PlatformStorageAddon[] | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_storage_addon_prices");
  if (error) return null;
  return parsePlatformStorageAddons(data);
}

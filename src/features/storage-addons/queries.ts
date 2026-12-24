import "server-only";

import { serverLog } from "@/lib/log-server";
import { createClient } from "@/lib/supabase/server";

import { parsePlatformStorageAddons, parseStorageAddons, type PlatformStorageAddon, type StorageAddons } from "./addons";

/** BIL-13 storage add-ons: the sizes on sale, the held add-on and the storage figures (owners and admins); null otherwise. */
export async function getStorageAddons(orgId: string): Promise<StorageAddons | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("billing_storage_addons", { p_org: orgId });
  if (error) {
    await serverLog("warn", "storage_addons.read_failed", { org_id: orgId, code: error.code ?? "unknown" });
    return null;
  }
  return parseStorageAddons(data);
}

/** BIL-13 storage add-ons: every size and price (platform staff); null when it cannot be read. */
export async function getPlatformStorageAddons(): Promise<PlatformStorageAddon[] | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_storage_addon_prices");
  if (error) return null;
  return parsePlatformStorageAddons(data);
}

import "server-only";

import { cache } from "react";

import { serverLog } from "@/lib/log-server";
import { createClient } from "@/lib/supabase/server";

// ADM-06: capability flags rolled out to a share of the businesses (app.rollout_flags, set from the platform panel).
// A flag gates only a feature marked as rolling out; it never replaces a plan key (plans.features), which every
// feature still checks on its own. The database decides (app.rollout_on: deny list, allow list, then a stable place of
// the business below the percent), and answers only to the business's own members.

// The features under gradual rollout (each key is created by its migration, off for everyone)
// QUO-19's automatic deposit link on quote acceptance (owner (619) ב; app.quote_accept_deposit asks app.rollout_on)
export const QUOTE_DEPOSIT_ROLLOUT = "quote_deposit_link";

/** The keys of the flags on for this business, read once per request; an unreadable answer = none (fail closed). */
export const rolloutFlags = cache(async (orgId: string): Promise<ReadonlySet<string>> => {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("rollout_flags_for", { p_org: orgId });
  if (error || !Array.isArray(data)) {
    await serverLog("warn", "rollout.read_failed", { org_id: orgId });
    return new Set();
  }
  return new Set(data.filter((key): key is string => typeof key === "string"));
});

/** Whether the flag is on for this business now (off for an unknown flag or a failed read). */
export async function rolloutOn(orgId: string, key: string): Promise<boolean> {
  return (await rolloutFlags(orgId)).has(key);
}

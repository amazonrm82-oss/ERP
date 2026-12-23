import "server-only";

import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

/** null while a TikTok connection is not verified: no counts are shown then (CAP-11 review finding 1). */
export type AdLeadCounts = { pending: number; givenUp: number; refused: number; done: number; lastReceivedAt: string | null };

export type AdLeadConnection = {
  id: string;
  provider: "google_ads_leads" | "tiktok_leads";
  externalId: string;
  name: string;
  status: "pending" | "connected" | "disconnected" | "error";
  secretSetAt: string | null;
  verifiedAt: string | null;
  lastErrorCode: string | null;
  counts: AdLeadCounts | null;
};

const STATUSES = new Set(["pending", "connected", "disconnected", "error"]);
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/**
 * CAP-13: the business's Google Ads and TikTok connections and their arrival counts (owners and admins; RLS decides).
 * Nothing here can read a key or a token: the connection row holds none, and the ciphertext is in schema app.
 */
export async function listAdLeadConnections(orgId: string): Promise<AdLeadConnection[]> {
  const supabase = await createClient();
  const [connections, summary] = await Promise.all([
    supabase
      .from("integrations")
      .select("id, provider, external_id, name, status, secret_set_at, verified_at, last_error_code")
      .eq("organization_id", orgId)
      .in("provider", ["google_ads_leads", "tiktok_leads"])
      .order("created_at")
      .order("id"),
    supabase.rpc("ad_lead_summary", { p_org: orgId }),
  ]);
  const rows = must(connections, "integrations");
  const counts = (must(summary, "ad_lead_summary") ?? {}) as Record<string, Record<string, unknown>>;
  return rows.map((row) => {
    const c = counts[row.id] ?? {};
    const shown = row.provider === "google_ads_leads" || c.verified === true;
    return {
      id: row.id,
      provider: row.provider === "tiktok_leads" ? "tiktok_leads" : "google_ads_leads",
      externalId: row.external_id ?? "",
      name: row.name,
      status: (STATUSES.has(row.status) ? row.status : "pending") as AdLeadConnection["status"],
      secretSetAt: row.secret_set_at,
      verifiedAt: row.verified_at,
      lastErrorCode: row.last_error_code,
      counts:
        shown && "pending" in c
          ? {
              pending: num(c.pending),
              givenUp: num(c.given_up),
              refused: num(c.refused),
              done: num(c.done),
              lastReceivedAt: typeof c.last_received_at === "string" ? c.last_received_at : null,
            }
          : null,
    };
  });
}

import "server-only";

import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

/** null while a TikTok connection is not verified: no counts are shown then (CAP-11 review finding 1). */
export type AdLeadCounts = { pending: number; givenUp: number; refused: number; done: number; lastReceivedAt: string | null };

/** Owner (834) ב: where the connection's leads go (its form's assign settings). */
export type AdLeadRouting = { assignMode: "owner" | "round_robin"; ownerId: string | null; teamId: string | null };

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
  routing: AdLeadRouting;
};

const STATUSES = new Set(["pending", "connected", "disconnected", "error"]);
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/**
 * CAP-13: the business's Google Ads and TikTok connections and their arrival counts (owners and admins; RLS decides).
 * Nothing here can read a key or a token: the connection row holds none, and the ciphertext is in schema app.
 */
export async function listAdLeadConnections(orgId: string): Promise<AdLeadConnection[]> {
  const supabase = await createClient();
  const [connections, summary, forms] = await Promise.all([
    supabase
      .from("integrations")
      .select("id, provider, external_id, name, status, secret_set_at, verified_at, last_error_code")
      .eq("organization_id", orgId)
      .in("provider", ["google_ads_leads", "tiktok_leads"])
      .order("created_at")
      .order("id"),
    supabase.rpc("ad_lead_summary", { p_org: orgId }),
    supabase
      .from("forms")
      .select("ad_lead_integration_id, assign_mode, owner_id, team_id")
      .eq("organization_id", orgId)
      .in("kind", ["google_ads", "tiktok"]),
  ]);
  const routes = new Map(
    must(forms, "forms").map((f) => [
      f.ad_lead_integration_id,
      { assignMode: f.assign_mode === "owner" ? "owner" : "round_robin", ownerId: f.owner_id, teamId: f.team_id } as AdLeadRouting,
    ]),
  );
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
      routing: routes.get(row.id) ?? { assignMode: "round_robin", ownerId: null, teamId: null },
    };
  });
}

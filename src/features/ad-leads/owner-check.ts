import "server-only";

import type { createClient } from "@/lib/supabase/server";

type Supabase = Awaited<ReturnType<typeof createClient>>;

/**
 * CAP-13 (CAP-11 review finding 3): owners and admins only, asked before a token or key is made or sent to a provider (the
 * database refuses others anyway). Read with the user's own session: their own membership row.
 */
export async function isOwnerOrAdmin(supabase: Supabase, orgId: string, userId: string): Promise<boolean> {
  const { data, error } = await supabase.from("memberships").select("role, status").eq("organization_id", orgId).eq("user_id", userId);
  if (error) return false;
  const row = data[0];
  return row !== undefined && row.status === "active" && (row.role === "owner" || row.role === "admin");
}

import "server-only";

import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { isApiKeyObject, type ApiKey } from "./model";

/** API-01: the keys the caller may see (owners and admins every key of the business, a member their own), newest first. */
export async function listApiKeys(orgId: string): Promise<ApiKey[]> {
  const supabase = await createClient();
  const rows =
    must(
      await supabase
        .from("api_keys")
        .select("id, user_id, name, key_prefix, read_only, objects, expires_at, revoked_at, revoked_reason, last_used_at, created_at")
        .eq("organization_id", orgId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: true })
        .limit(500),
      "api keys",
    ) ?? [];
  return rows.map((row) => ({
    id: row.id,
    userId: row.user_id,
    name: row.name,
    prefix: row.key_prefix,
    readOnly: row.read_only,
    objects: row.objects.filter(isApiKeyObject),
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    revokedReason: row.revoked_reason,
    lastUsedAt: row.last_used_at,
    createdAt: row.created_at,
  }));
}

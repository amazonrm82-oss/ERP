import "server-only";

import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

export type SensitiveMode = { on: boolean; since: string | null; by: string | null; requireMfa: boolean };

/**
 * PRV-05: the business's sensitive information mode and its two-step verification requirement, read with the user's
 * session (every member reads the row: their views of records are logged while it is on).
 */
export async function getSensitiveMode(orgId: string): Promise<SensitiveMode> {
  const supabase = await createClient();
  const [row, org] = await Promise.all([
    supabase.from("org_privacy_settings").select("sensitive_mode, sensitive_mode_at, sensitive_mode_by").eq("organization_id", orgId).maybeSingle(),
    supabase.from("organizations").select("require_mfa").eq("id", orgId).maybeSingle(),
  ]);
  const settings = must(row, "sensitive mode");
  const organization = must(org, "organization");
  return {
    on: settings?.sensitive_mode === true,
    since: settings?.sensitive_mode_at ?? null,
    by: settings?.sensitive_mode_by ?? null,
    requireMfa: organization?.require_mfa === true,
  };
}

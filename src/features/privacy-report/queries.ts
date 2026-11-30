import "server-only";

import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { EXPORT_DAYS, INACTIVE_DAYS, parseInactiveMembers, type InactiveMember } from "./report";

/**
 * PRK-05: the active members who have not signed in for INACTIVE_DAYS (or never), through the one narrow definer
 * public.privacy_report_inactive_members (owners and admins; ids and the sign-in time only).
 */
export async function listInactiveMembers(orgId: string): Promise<InactiveMember[]> {
  const supabase = await createClient();
  return parseInactiveMembers(must(await supabase.rpc("privacy_report_inactive_members", { p_org: orgId, p_days: INACTIVE_DAYS }), "privacy report inactive"));
}

/** PRK-05: how many exports the business's people made in the last EXPORT_DAYS days (audit_log, RLS: owners and admins). */
export async function countRecentExports(orgId: string, now: number): Promise<number> {
  const supabase = await createClient();
  const { count, error } = await supabase
    .from("audit_log")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", orgId)
    .in("action", ["export", "person_export"])
    .gte("created_at", new Date(now - EXPORT_DAYS * 86_400_000).toISOString());
  if (error) throw new Error(`audit_log count failed: ${error.code}`);
  return count ?? 0;
}

/** PRK-05: the privacy requests that are not done or refused yet (RLS: owners and admins). */
export async function countOpenPrivacyRequests(orgId: string): Promise<number> {
  const supabase = await createClient();
  const { count, error } = await supabase
    .from("privacy_requests")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", orgId)
    .in("status", ["new", "verifying", "in_progress"]);
  if (error) throw new Error(`privacy_requests count failed: ${error.code}`);
  return count ?? 0;
}

/** PRV-01's own preview: how many leads the policy's months would take now (owners and admins). */
export async function countPastRetention(orgId: string, months: number): Promise<number> {
  const supabase = await createClient();
  const data = must(await supabase.rpc("lead_retention_preview", { p_org: orgId, p_months: months }), "lead retention preview");
  const now = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>).now : null;
  return typeof now === "number" ? now : 0;
}

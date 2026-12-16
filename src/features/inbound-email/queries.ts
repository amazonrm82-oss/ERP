import "server-only";

import { createClient } from "@/lib/supabase/server";

export type IntakeAddress = { inPlan: boolean; active: boolean; localPart: string | null };

/**
 * CAP-14: the business's intake address, for owners and admins (public.email_intake_address, a definer that answers only
 * them; anyone else gets null). Read with the user's session.
 */
export async function getIntakeAddress(orgId: string): Promise<IntakeAddress | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("email_intake_address", { p_org: orgId });
  if (error || !data || typeof data !== "object") return null;
  const row = data as { in_plan?: boolean; active?: boolean; local_part?: string | null };
  return { inPlan: row.in_plan === true, active: row.active === true, localPart: typeof row.local_part === "string" ? row.local_part : null };
}

export type BccAddress = { localPart: string } | { refused: "member" | "feature" | "error" };

/**
 * EML-03: the caller's own BCC address in the business, made the first time it is asked for (public.email_bcc_address; only
 * an active non-viewer member with the plan key gets one).
 */
export async function getMyBccAddress(orgId: string): Promise<BccAddress> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("email_bcc_address", { p_org: orgId });
  if (error || !data || typeof data !== "object") return { refused: "error" };
  const row = data as { local_part?: string; refused?: string };
  if (typeof row.local_part === "string") return { localPart: row.local_part };
  return { refused: row.refused === "feature" ? "feature" : "member" };
}

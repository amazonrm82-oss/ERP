import "server-only";

import { createClient } from "@/lib/supabase/server";

/** `open` is false while CAP-14 waits for the owner's approval (app.email_lead_intake_on); then no address is shown */
export type IntakeAddress = { open: boolean; inPlan: boolean; active: boolean; localPart: string | null };

/**
 * CAP-14: the business's intake address, for owners and admins (public.email_intake_address, a definer that answers only
 * them; anyone else gets null). Read with the user's session.
 */
export async function getIntakeAddress(orgId: string): Promise<IntakeAddress | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("email_intake_address", { p_org: orgId });
  if (error || !data || typeof data !== "object") return null;
  const row = data as { open?: boolean; in_plan?: boolean; active?: boolean; local_part?: string | null };
  const open = row.open === true;
  return {
    open,
    inPlan: row.in_plan === true,
    active: open && row.active === true,
    localPart: open && typeof row.local_part === "string" ? row.local_part : null,
  };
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

export type SharedInbox = {
  id: string;
  label: string;
  active: boolean;
  localPart: string | null;
  assignMode: "none" | "round_robin";
  teamId: string | null;
  /** the inbox's team was deleted, so its round robin was switched off (021911) */
  teamRemoved: boolean;
  /** TKT-02: each email to this inbox also opens a support ticket */
  opensTickets: boolean;
};
export type SharedInboxes = { inPlan: boolean; max: number; activeCount: number; items: SharedInbox[]; ticketsInPlan: boolean };

/** EML-07: the business's shared inboxes, for owners and admins (public.shared_inboxes_list); anyone else gets null. */
export async function getSharedInboxes(orgId: string): Promise<SharedInboxes | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("shared_inboxes_list", { p_org: orgId });
  if (error || !data || typeof data !== "object") return null;
  const row = data as { in_plan?: boolean; max?: number; active_count?: number; items?: unknown; tickets_in_plan?: boolean };
  const items: SharedInbox[] = [];
  for (const raw of Array.isArray(row.items) ? row.items : []) {
    const item = raw as Record<string, unknown>;
    if (typeof item.id !== "string" || typeof item.label !== "string") continue;
    const active = item.active === true;
    items.push({
      id: item.id,
      label: item.label,
      active,
      localPart: active && typeof item.local_part === "string" ? item.local_part : null,
      assignMode: item.assign_mode === "round_robin" ? "round_robin" : "none",
      teamId: typeof item.team_id === "string" ? item.team_id : null,
      teamRemoved: item.team_removed === true,
      opensTickets: item.opens_tickets === true,
    });
  }
  const max = typeof row.max === "number" ? row.max : 3;
  const activeCount = typeof row.active_count === "number" ? row.active_count : items.filter((item) => item.active).length;
  return { inPlan: row.in_plan === true, max, activeCount, items, ticketsInPlan: row.tickets_in_plan === true };
}

import { createClient } from "@/lib/supabase/server";
import { must } from "@/lib/db-read";

import { NPS_INTERVAL_DEFAULT, parseNpsReport, parseNpsSummary, type NpsReport, type NpsSummary } from "./nps";

export type NpsSettings = { enabled: boolean; intervalMonths: number };

/** RET-03: the business's switch and period (no row = off, 6 months). */
export async function getNpsSettings(orgId: string): Promise<NpsSettings> {
  const supabase = await createClient();
  const row = must(await supabase.from("nps_settings").select("enabled, interval_months").eq("organization_id", orgId).maybeSingle(), "nps_settings");
  return { enabled: row?.enabled ?? false, intervalMonths: row?.interval_months ?? NPS_INTERVAL_DEFAULT };
}

/** The card's latest score of a contact, with the user's session. */
export async function getNpsSummary(orgId: string, contactId: string): Promise<NpsSummary> {
  const supabase = await createClient();
  return parseNpsSummary(must(await supabase.rpc("nps_contact_summary", { p_org: orgId, p_contact: contactId }), "nps_contact_summary"));
}

export async function getNpsReport(orgId: string, from: string, to: string): Promise<NpsReport> {
  const supabase = await createClient();
  return parseNpsReport(must(await supabase.rpc("nps_report", { p_org: orgId, p_from: from, p_to: to }), "nps_report"));
}

export type NpsDueContact = { contactId: string; name: string; lastScore: number | null; lastRespondedOn: string | null };

export async function getNpsDueContacts(orgId: string): Promise<NpsDueContact[]> {
  const supabase = await createClient();
  const rows = must(await supabase.rpc("nps_due_contacts", { p_org: orgId, p_limit: 100 }), "nps_due_contacts") ?? [];
  return rows.map((r) => ({ contactId: r.contact_id, name: r.full_name ?? "ללא שם", lastScore: r.last_score, lastRespondedOn: r.last_responded_on }));
}

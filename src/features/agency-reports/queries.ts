import "server-only";

import { createClient } from "@/lib/supabase/server";

import { agencyReportsFrom, publicAgencyReportFrom, type AgencyReportRow, type PublicAgencyReport } from "./public";

/**
 * CHN-02: the business's monthly reports that were not set aside (owners and admins; anyone else gets none). A failed read
 * answers null, so the screen says so.
 */
export async function listAgencyReports(orgId: string): Promise<AgencyReportRow[] | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("agency_reports_list", { p_org: orgId });
  if (error) return null;
  return agencyReportsFrom(data);
}

export type AgencyReportPreview =
  | { ok: true; report: PublicAgencyReport & { status?: string } }
  | { ok: false; reason: "not-found" | "costs" | "error" };

/** One report as the client will see it, for the owner's or admin's check before approving. */
export async function getAgencyReportPreview(orgId: string, reportId: string): Promise<AgencyReportPreview> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("agency_report_preview", { p_org: orgId, p_report: reportId });
  if (error) {
    if (error.code === "P0002" || error.code === "42501") return { ok: false, reason: "not-found" };
    if (error.hint === "agency_report:costs") return { ok: false, reason: "costs" };
    return { ok: false, reason: "error" };
  }
  const report = publicAgencyReportFrom(data, true);
  return report ? { ok: true, report } : { ok: false, reason: "error" };
}

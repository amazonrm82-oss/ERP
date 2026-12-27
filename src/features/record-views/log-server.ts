import "server-only";

import { serverLog } from "@/lib/log-server";
import { projectFileViewOrder } from "@/features/projects/model";
import { createClient } from "@/lib/supabase/server";

export type ViewedRecordType = "lead" | "contact" | "company" | "deal";

/**
 * PRV-05: notes one view of a record (its page or side panel, or one of its files) in the business's view log, with the
 * user's session (public.record_view_log: nothing happens outside sensitive information mode, and only for a record the
 * person reads). Never throws and never holds the page up for long: a failed write is one log line, the page goes on.
 */
export async function logRecordView(orgId: string, type: ViewedRecordType, id: string, kind: "card" | "file" = "card"): Promise<boolean> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("record_view_log", { p_org: orgId, p_type: type, p_id: id, p_kind: kind });
    if (error) await serverLog("warn", "record_views.log_failed", { org_id: orgId, kind: type, code: error.code ?? null });
    return !error && data === true;
  } catch {
    await serverLog("warn", "record_views.log_failed", { org_id: orgId, kind: type, code: "exception" });
    return false;
  }
}

/**
 * Owner (975) ב: opening a project's file is a view of the project's contact, else its company, else its deal: the first of
 * them the person reads. public.record_view_log answers true only when it wrote (sensitive mode, a record the person
 * reads), so the candidates are asked in order and the first write ends it; outside the mode nothing is written.
 */
export async function logProjectFileView(orgId: string, project: { contactId: string | null; companyId: string | null; dealId: string | null }): Promise<void> {
  const candidates = projectFileViewOrder(project);
  if (candidates.length === 0) return;
  // the mode is read once (members read the business's privacy settings); outside it no candidate is asked. A failed
  // read falls through to the per-record calls, which judge the mode themselves.
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.from("org_privacy_settings").select("sensitive_mode").eq("organization_id", orgId).maybeSingle();
    if (!error && !data?.sensitive_mode) return;
  } catch {
    // ask the records below
  }
  for (const [type, id] of candidates) {
    if (await logRecordView(orgId, type, id, "file")) return;
  }
}


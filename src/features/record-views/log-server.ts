import "server-only";

import { serverLog } from "@/lib/log-server";
import { createClient } from "@/lib/supabase/server";

export type ViewedRecordType = "lead" | "contact" | "company" | "deal";

/**
 * PRV-05: notes one view of a record (its page or side panel, or one of its files) in the business's view log, with the
 * user's session (public.record_view_log: nothing happens outside sensitive information mode, and only for a record the
 * person reads). Never throws and never holds the page up for long: a failed write is one log line, the page goes on.
 */
export async function logRecordView(orgId: string, type: ViewedRecordType, id: string, kind: "card" | "file" = "card"): Promise<void> {
  try {
    const supabase = await createClient();
    const { error } = await supabase.rpc("record_view_log", { p_org: orgId, p_type: type, p_id: id, p_kind: kind });
    if (error) await serverLog("warn", "record_views.log_failed", { org_id: orgId, kind: type, code: error.code ?? null });
  } catch {
    await serverLog("warn", "record_views.log_failed", { org_id: orgId, kind: type, code: "exception" });
  }
}

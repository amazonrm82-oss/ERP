import "server-only";

import { createClient } from "@/lib/supabase/server";

/**
 * May the person edit this record now, by the database's own rule (public.record_edit_allowed, migration
 * _heb_ai_completions.sql: the record's update policies with the PRM-03 custom role, the PRM-04 pipeline rule and live
 * REC-12 edit shares), read with the person's own session. A failed read answers false (fail closed). AI-05 and AIX-07 ask it
 * before a credit is taken, so no credit is spent on a record the update would refuse.
 */
export async function recordEditAllowed(orgId: string, kind: "lead" | "contact" | "company" | "deal", recordId: string): Promise<boolean> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("record_edit_allowed", { p_org: orgId, p_kind: kind, p_id: recordId });
  return !error && data === true;
}

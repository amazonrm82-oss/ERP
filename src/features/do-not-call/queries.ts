import "server-only";

import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { DO_NOT_CALL_BATCH, type DoNotCallKind } from "./model";

/**
 * CNS-12: the ids among these leads or contacts whose primary phone is marked "אל תתקשר", read with the user's session
 * (public.do_not_call_records is security invoker: only records the person reads are answered).
 */
export async function getDoNotCall(orgId: string, kind: DoNotCallKind, ids: readonly string[]): Promise<Set<string>> {
  const unique = [...new Set(ids.filter(Boolean))];
  const found = new Set<string>();
  if (unique.length === 0) return found;
  const supabase = await createClient();
  for (let start = 0; start < unique.length; start += DO_NOT_CALL_BATCH) {
    const chunk = unique.slice(start, start + DO_NOT_CALL_BATCH);
    const rows = must(await supabase.rpc("do_not_call_records", { p_org: orgId, p_kind: kind, p_ids: chunk }), "do not call records") ?? [];
    for (const id of rows) found.add(id);
  }
  return found;
}

/** One record: is its primary phone marked? */
export async function isDoNotCall(orgId: string, kind: DoNotCallKind, id: string): Promise<boolean> {
  return (await getDoNotCall(orgId, kind, [id])).has(id);
}

import "server-only";

import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { isCallScriptKind, type CallScript } from "./defaults";

/** The business's call scripts (at most 200), in order; every member reads them. */
export async function listCallScripts(orgId: string, stageId?: string): Promise<CallScript[]> {
  const supabase = await createClient();
  let query = supabase.from("call_scripts").select("id, stage_id, kind, title, body, position, is_active").eq("organization_id", orgId);
  if (stageId) query = query.or(`stage_id.is.null,stage_id.eq.${stageId}`).eq("is_active", true);
  const rows = must(await query.order("position").order("id").limit(500), "call_scripts");
  return rows.map((r) => ({
    id: r.id,
    stageId: r.stage_id,
    kind: isCallScriptKind(r.kind) ? r.kind : "script",
    title: r.title,
    body: r.body,
    position: r.position,
    isActive: r.is_active,
  }));
}

import "server-only";

import { serverLog } from "@/lib/log-server";
import { createClient } from "@/lib/supabase/server";

import { parseNumberingRuns, type NumberingRun } from "./numbering";

// FLD-12 (owner (540) ב): the background numbering runs, read with the user's session through
// public.computed_numbering_status (owners and admins; [] for anyone else). A failed read shows nothing and logs one line;
// it never breaks the page.

/** The business's numbering runs by field id. */
export async function getNumberingRuns(orgId: string): Promise<Map<string, NumberingRun>> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("computed_numbering_status", { p_org: orgId });
  if (error) {
    await serverLog("error", "computed_fields.numbering_read_failed", { org_id: orgId, code: error.code });
    return new Map();
  }
  return new Map(parseNumberingRuns(data).map((run) => [run.fieldId, run]));
}

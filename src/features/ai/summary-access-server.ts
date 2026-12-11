import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/database.types";
import { serverLog } from "@/lib/log-server";
import { errorCode } from "@/lib/db-read";

import type { AiRecordKind } from "./record-ai";

const SHARE_COLUMN = { lead: "lead_id", contact: "contact_id", deal: "deal_id" } as const;

/**
 * Owner's answer (711) ב: a summary starts private also when the person may see the record, or part of what was
 * summarized, only through a record share (REC-12) or as an absence deputy (HEB-08). Read with the person's own session:
 * their own share row of this record, and any leave of the business where they stand in as deputy around today (a day
 * either side, so a time-zone edge never makes it public). Any read error answers true: the safe side is private.
 */
export async function seenThroughShareOrDeputy(
  supabase: SupabaseClient<Database>,
  orgId: string,
  kind: AiRecordKind,
  recordId: string,
  userId: string,
): Promise<boolean> {
  const now = Date.now();
  const yesterday = new Date(now - 86_400_000).toISOString().slice(0, 10);
  const tomorrow = new Date(now + 86_400_000).toISOString().slice(0, 10);
  const [share, deputy] = await Promise.all([
    supabase
      .from("record_shares")
      .select("id")
      .eq("organization_id", orgId)
      .eq("user_id", userId)
      .eq(SHARE_COLUMN[kind], recordId)
      .or(`ends_on.is.null,ends_on.gte.${yesterday}`)
      .limit(1),
    supabase
      .from("member_leaves")
      .select("id")
      .eq("organization_id", orgId)
      .eq("deputy_id", userId)
      .lte("starts_on", tomorrow)
      .gte("ends_on", yesterday)
      .limit(1),
  ]);
  if (share.error || deputy.error) {
    await serverLog("warn", "ai.summary_access_read_failed", { org_id: orgId, code: errorCode(share.error ?? deputy.error) });
    return true;
  }
  return (share.data?.length ?? 0) > 0 || (deputy.data?.length ?? 0) > 0;
}

import "server-only";

import type { MembershipRole } from "@/lib/database.types";
import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { SHARE_COLUMN, type RecordShare, type ShareKind, type ShareLevel } from "./model";

/** REC-12: the shares of one record the caller may see (owners/admins and sharers all, a member their own). */
export async function listRecordShares(orgId: string, kind: ShareKind, recordId: string): Promise<{ userId: string; id: string; level: ShareLevel; endsOn: string | null }[]> {
  const supabase = await createClient();
  const rows =
    must(
      await supabase
        .from("record_shares")
        .select("id, user_id, level, ends_on")
        .eq("organization_id", orgId)
        .eq(SHARE_COLUMN[kind], recordId)
        .order("created_at", { ascending: true }),
      "record shares",
    ) ?? [];
  return rows.map((row) => ({ id: row.id, userId: row.user_id, level: row.level as ShareLevel, endsOn: row.ends_on }));
}

export function withNames(rows: Awaited<ReturnType<typeof listRecordShares>>, names: Map<string, string>): RecordShare[] {
  return rows.map((row) => ({ ...row, name: names.get(row.userId) ?? "משתמש" }));
}

/** Who may share (= app.can_share_record's first part; the database judges the record too). */
export function maySharePerRole(role: MembershipRole | null): boolean {
  return role === "owner" || role === "admin" || role === "manager";
}

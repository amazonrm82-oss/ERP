import "server-only";

import { getListColumns } from "@/features/list-columns/queries";
import { prepareListFilter } from "@/features/list-filters/prepare";
import { segmentFilter } from "@/features/segments/model";
import { errorCode } from "@/lib/db-read";
import { dbErrorMessage } from "@/lib/errors";
import { readAllPages } from "@/lib/paged-read";
import type { createClient } from "@/lib/supabase/server";

import { CAMPAIGN_RECIPIENTS_MAX } from "./model";

type Supabase = Awaited<ReturnType<typeof createClient>>;

/**
 * The segment's records as the person sees them now (re-validated at use): a static segment's members through its member
 * rows (RLS shows only records the person reads), a dynamic one through the list's own filter. Records in the bin are left
 * out. The database judges every id again. Shared by campaigns (CMP-01) and sequences (CMP-04).
 */
export async function segmentRecordIds(
  supabase: Supabase,
  userId: string,
  orgId: string,
  segmentId: string,
): Promise<{ ids: string[]; complete: boolean } | { error: string }> {
  const { data: segment, error } = await supabase
    .from("segments")
    .select("id, object_type, kind, filter")
    .eq("organization_id", orgId)
    .eq("id", segmentId)
    .maybeSingle();
  if (error) return { error: dbErrorMessage(error) };
  if (!segment) return { error: "הסגמנט לא נמצא. בחרו סגמנט אחר." };
  const objectType = segment.object_type === "contact" ? "contact" : "lead";
  const table = objectType === "lead" ? "leads" : "contacts";
  if (segment.kind === "static") {
    const column = objectType === "lead" ? "lead_id" : "contact_id";
    const members = await readAllPages(
      async (from, to) => {
        const { data, error: readError } = await supabase
          .from("segment_members")
          .select("id, lead_id, contact_id")
          .eq("organization_id", orgId)
          .eq("segment_id", segmentId)
          .order("id")
          .range(from, to);
        if (readError) throw new Error(readError.code ?? "segment_members");
        return data;
      },
      { limit: CAMPAIGN_RECIPIENTS_MAX },
    );
    const ids = members.rows.map((r) => (column === "lead_id" ? r.lead_id : r.contact_id)).filter((id): id is string => id !== null);
    return { ids, complete: members.complete };
  }
  const filter = segmentFilter(segment.filter);
  if (!filter) return { error: "הסינון של הסגמנט כבר לא תקין. פתחו את הסגמנט ושמרו אותו מחדש." };
  const columns = await getListColumns(orgId, objectType);
  const prepared = await prepareListFilter(orgId, objectType, JSON.stringify(filter), userId, columns.fields, { segment: true });
  const records = await readAllPages(
    async (from, to) => {
      let query = supabase.from(table).select("id").eq("organization_id", orgId).is("deleted_at", null);
      if (prepared.logic) query = query.or(prepared.logic);
      const { data, error: readError } = await query.order("id").range(from, to);
      if (readError) throw new Error(`segment records read failed: ${errorCode(readError)}`);
      return data;
    },
    { limit: CAMPAIGN_RECIPIENTS_MAX },
  );
  return { ids: records.rows.map((r) => r.id), complete: records.complete };
}


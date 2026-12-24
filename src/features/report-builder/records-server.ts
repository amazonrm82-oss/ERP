import "server-only";

import { z } from "zod";

import { exportRecordsByIds } from "@/features/list-export/server";
import { MEETING_STATUS_LABEL, MEETING_TYPE_LABEL } from "@/features/meetings/schema";
import { getUserNames } from "@/features/shell/queries";
import type { Json } from "@/lib/database.types";
import { must } from "@/lib/db-read";
import { GENERIC_ERROR } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";
import { readAllPagesByIds } from "@/lib/paged-read";
import { createClient } from "@/lib/supabase/server";

import { RB_OBJECTS, type RbObject } from "./catalog";
import { RECORDS_SHEET_MAX, type RecordsTable } from "./export-file";
import { specErrorMessage } from "./queries";
import type { DashboardFilters, RbSpec } from "./spec";

// RPT-04 export (owner (853) ב): the records behind a saved builder report, read with the user's own session.
// public.custom_report_records answers the ids (the same object, filter and period as the run, under the caller's RLS); the
// cells come from the list export of the object's type (its default columns), meetings from their own small table.

const recordsAnswer = z.union([
  z.object({ allowed: z.literal(false) }),
  z.object({
    allowed: z.literal(true),
    object: z.enum(RB_OBJECTS),
    ids: z.array(z.string().uuid()).max(RECORDS_SHEET_MAX),
    more: z.boolean(),
  }),
]);

export type RecordIds = { allowed: false } | { allowed: true; object: RbObject; ids: string[]; more: boolean };

export async function customReportRecordIds(
  orgId: string,
  spec: RbSpec,
  filters: DashboardFilters = {},
): Promise<{ ok: true; value: RecordIds } | { ok: false; message: string }> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("custom_report_records", {
    p_org: orgId,
    p_spec: spec as unknown as Json,
    p_filters: filters as unknown as Json,
  });
  if (error) return { ok: false, message: specErrorMessage(error) };
  const parsed = recordsAnswer.safeParse(data);
  if (!parsed.success) return { ok: false, message: GENERIC_ERROR };
  return { ok: true, value: parsed.data };
}

const MEETING_HEADER = ["כותרת", "התחלה", "סיום", "סטטוס", "סוג", "מיקום", "מארגן"];

/** A report's meetings by id (the user's session; RLS decides), in the order of `ids`. */
async function meetingRecords(orgId: string, ids: string[]): Promise<RecordsTable> {
  const supabase = await createClient();
  const rows = await readAllPagesByIds(ids, async (slice, from, to) =>
    must(
      await supabase
        .from("meetings")
        .select("id, title, starts_at, ends_at, status, meeting_type, location, owner_id")
        .eq("organization_id", orgId)
        .in("id", slice)
        .order("id")
        .range(from, to),
      "meetings",
    ),
  );
  const owners = await getUserNames(rows.map((row) => row.owner_id));
  const place = new Map(ids.map((id, index) => [id, index]));
  rows.sort((x, y) => (place.get(x.id) ?? 0) - (place.get(y.id) ?? 0));
  return {
    header: MEETING_HEADER,
    body: rows.map((row) => [
      row.title,
      formatDateTime(row.starts_at),
      formatDateTime(row.ends_at),
      MEETING_STATUS_LABEL[row.status] ?? row.status,
      MEETING_TYPE_LABEL[row.meeting_type] ?? "",
      row.location ?? "",
      row.owner_id ? (owners.get(row.owner_id) ?? "") : "",
    ]),
  };
}

/** The records sheet of a report: the object's default list columns (the list export's cells), or the meetings table. */
export async function customReportRecordsTable(orgId: string, object: RbObject, ids: string[]): Promise<RecordsTable> {
  if (ids.length > RECORDS_SHEET_MAX) throw new Error("customReportRecordsTable: too many ids");
  if (object === "meeting") return meetingRecords(orgId, ids);
  return exportRecordsByIds(orgId, object, ids);
}

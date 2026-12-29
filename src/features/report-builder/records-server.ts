import "server-only";

import { z } from "zod";

import { defaultListColumnKeys, exportRecordsByIds } from "@/features/list-export/server";
import { MEETING_STATUS_LABEL, MEETING_TYPE_LABEL } from "@/features/meetings/schema";
import { getUserNames } from "@/features/shell/queries";
import type { Json } from "@/lib/database.types";
import { must } from "@/lib/db-read";
import { GENERIC_ERROR } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";
import { readAllPagesByIds } from "@/lib/paged-read";
import { createClient } from "@/lib/supabase/server";

import { RB_FIELDS, RB_OBJECTS, type RbObject } from "./catalog";
import { RECORDS_SHEET_MAX, withGroupColumns, type RecordGroup, type RecordItem, type RecordsTable } from "./export-file";
import { specErrorMessage, type RbFieldView } from "./queries";
import type { DashboardFilters, RbSpec } from "./spec";

// RPT-04 export (owner (853) ב): the records behind a saved builder report, read with the user's own session.
// public.custom_report_records answers the ids (the same object, filter and period as the run, under the caller's RLS); the
// cells come from the list export of the object's type (its default columns), meetings from their own small table.

const key = z.string().nullable().optional();
const recordsAnswer = z.union([
  z.object({ allowed: z.literal(false) }),
  z.object({
    allowed: z.literal(true),
    object: z.enum(RB_OBJECTS),
    groups: z.array(z.object({ key: z.string(), kind: z.string(), bucket: z.string().nullable().optional() })),
    items: z
      .array(
        z.object({
          id: z.string().uuid(),
          k1: key,
          l1: key,
          k2: key,
          l2: key,
          // the timeline's own fields (its list has no export to read cells from)
          activity: z
            .object({ type: z.string(), author: z.string().uuid().nullable(), at: z.string(), record: z.string() })
            .optional(),
        }),
      )
      .max(RECORDS_SHEET_MAX),
    more: z.boolean(),
  }),
]);

export type ActivityCells = { type: string; author: string | null; at: string; record: string };

export type RecordIds =
  | { allowed: false }
  | {
      allowed: true;
      object: RbObject;
      groups: RecordGroup[];
      items: RecordItem[];
      ids: string[];
      more: boolean;
      activities?: Map<string, ActivityCells>;
    };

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
  if (!parsed.data.allowed) return { ok: true, value: { allowed: false } };
  const value = parsed.data;
  return {
    ok: true,
    value: {
      allowed: true,
      object: value.object,
      groups: value.groups.map((g) => ({ key: g.key, kind: g.kind, bucket: g.bucket ?? null })),
      items: value.items.map((i) => ({ id: i.id, k1: i.k1 ?? null, l1: i.l1 ?? null, k2: i.k2 ?? null, l2: i.l2 ?? null })),
      ids: value.items.map((i) => i.id),
      more: value.more,
      ...(value.object === "activity"
        ? { activities: new Map(value.items.flatMap((i) => (i.activity ? [[i.id, i.activity] as const] : []))) }
        : {}),
    },
  };
}

const MEETING_HEADER = ["כותרת", "התחלה", "סיום", "סטטוס", "סוג", "מיקום", "מארגן"];
// the builder's meeting keys these columns already show (status, type, organizer, start)
const MEETING_KEYS = ["title", "starts", "status", "meeting_type", "owner"];

/** A report's meetings by id (the user's session; RLS decides), in the order of `ids`. */
async function meetingRecords(orgId: string, ids: string[]): Promise<RecordsTable & { rowIds: string[] }> {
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
    rowIds: rows.map((row) => row.id),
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

const ACTIVITY_HEADER = ["סוג הפעילות", "נרשמה על ידי", "תאריך", "סוג רשומה"];
// the builder's timeline keys these columns already show
const ACTIVITY_KEYS = ["type", "author", "created", "record"];

/** A report's timeline entries from the answer's own fields (never the body), in the order of the items. */
async function activityRecords(answer: { items: RecordItem[] }, cells: Map<string, ActivityCells>): Promise<RecordsTable & { rowIds: string[] }> {
  const rows = answer.items.flatMap((item) => {
    const cell = cells.get(item.id);
    return cell ? [{ id: item.id, ...cell }] : [];
  });
  const authors = await getUserNames(rows.map((row) => row.author));
  const label = (field: string, value: string) => RB_FIELDS.activity.find((f) => f.key === field)?.options?.find((o) => o.value === value)?.label ?? value;
  return {
    header: ACTIVITY_HEADER,
    rowIds: rows.map((row) => row.id),
    body: rows.map((row) => [
      label("type", row.type),
      row.author ? (authors.get(row.author) ?? "") : "",
      formatDateTime(row.at),
      label("record", row.record),
    ]),
  };
}

/**
 * The records sheet of a report: the object's default list columns (the list export's cells), or the meetings table, and
 * (owner (859) א) the report's group fields as further columns when they are not among them, with the run's own labels.
 */
export async function customReportRecordsTable(
  orgId: string,
  answer: { object: RbObject; groups: RecordGroup[]; items: RecordItem[]; activities?: Map<string, ActivityCells> },
  fields: RbFieldView[],
): Promise<RecordsTable> {
  const ids = answer.items.map((item) => item.id);
  if (ids.length > RECORDS_SHEET_MAX) throw new Error("customReportRecordsTable: too many ids");
  const object = answer.object;
  if (object === "activity") {
    const base = await activityRecords(answer, answer.activities ?? new Map());
    return withGroupColumns(base, answer, fields, ACTIVITY_KEYS);
  }
  const base = object === "meeting" ? await meetingRecords(orgId, ids) : await exportRecordsByIds(orgId, object, ids);
  const shownKeys = object === "meeting" ? MEETING_KEYS : defaultListColumnKeys(object);
  return withGroupColumns(base, answer, fields, shownKeys);
}

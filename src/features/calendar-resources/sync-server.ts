import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/database.types";
import { dbErrorMessage } from "@/lib/errors";

import { parsePickerAnswer } from "./model";

type Client = SupabaseClient<Database>;

/**
 * CAL-17: makes a meeting's resources exactly `wanted`, with the user's session (RLS: whoever may edit the meeting; the
 * database refuses a resource already booked for that time, hint meeting_resource:taken). Removals first, so a resource
 * dropped from the form never blocks the rest. Answers null when done, else a Hebrew message.
 */
export async function syncMeetingResources(supabase: Client, orgId: string, meetingId: string, wanted: string[]): Promise<string | null> {
  const { data: current, error } = await supabase
    .from("meeting_resources")
    .select("resource_id")
    .eq("organization_id", orgId)
    .eq("meeting_id", meetingId);
  if (error) return dbErrorMessage(error);
  const have = new Set(current.map((row) => row.resource_id));
  const removed = [...have].filter((id) => !wanted.includes(id));
  // in id order, the order every writer locks resources in (no deadlock between two saves)
  const added = wanted.filter((id) => !have.has(id)).sort();
  if (removed.length > 0) {
    const { error: removeError } = await supabase
      .from("meeting_resources")
      .delete()
      .eq("organization_id", orgId)
      .eq("meeting_id", meetingId)
      .in("resource_id", removed);
    if (removeError) return dbErrorMessage(removeError);
  }
  if (added.length > 0) {
    const { error: addError } = await supabase
      .from("meeting_resources")
      .insert(added.map((resourceId) => ({ organization_id: orgId, meeting_id: meetingId, resource_id: resourceId })));
    if (addError) return dbErrorMessage(addError);
  }
  return null;
}

/** Lets go of the meeting's resources that are not in `keep` (before a move, so they never block it). Null when done. */
export async function releaseMeetingResources(supabase: Client, orgId: string, meetingId: string, keep: string[]): Promise<string | null> {
  let query = supabase.from("meeting_resources").delete().eq("organization_id", orgId).eq("meeting_id", meetingId);
  if (keep.length > 0) query = query.not("resource_id", "in", `(${keep.join(",")})`);
  const { error } = await query;
  return error ? dbErrorMessage(error) : null;
}

/**
 * Before a new meeting (or series) is saved: the names of the wanted resources already booked at any of its times, as one
 * Hebrew message; null when all are free (or the check cannot be read: the database still refuses a clash on save).
 */
export async function takenResourcesMessage(
  supabase: Client,
  orgId: string,
  input: { spans: Array<{ startsAt: string; endsAt: string }>; before: number | null; after: number | null; wanted: string[] },
): Promise<string | null> {
  const taken = new Map<string, string>();
  for (const span of input.spans.slice(0, 52)) {
    const { data, error } = await supabase.rpc("calendar_resources_for_meeting", {
      p_org: orgId,
      p_starts: span.startsAt,
      p_ends: span.endsAt,
      p_before: input.before ?? 0,
      p_after: input.after ?? 0,
      p_exclude: null,
    });
    if (error) return null;
    const answer = parsePickerAnswer(data);
    for (const resource of answer?.resources ?? []) {
      if (resource.taken && input.wanted.includes(resource.id)) taken.set(resource.id, resource.name);
    }
  }
  if (taken.size === 0) return null;
  const names = [...taken.values()].join(", ");
  return input.spans.length > 1 ? `כבר משוריין לפגישה אחרת באחד המועדים של הסדרה: ${names}. בחרו משאב אחר או זמן אחר.` : `כבר משוריין לפגישה אחרת בזמן הזה: ${names}. בחרו משאב אחר או זמן אחר.`;
}

/**
 * Books the given resources again for a meeting (the undo after a failed move), in id order. Answers null when done, else
 * the names of the rooms and equipment that could not be booked back, for the person to book by hand.
 */
export async function restoreMeetingResources(supabase: Client, orgId: string, meetingId: string, ids: string[]): Promise<string | null> {
  if (ids.length === 0) return null;
  const sorted = [...ids].sort();
  const { error } = await supabase
    .from("meeting_resources")
    .insert(sorted.map((resourceId) => ({ organization_id: orgId, meeting_id: meetingId, resource_id: resourceId })));
  if (!error) return null;
  const { data, error: readError } = await supabase.from("calendar_resources").select("name").eq("organization_id", orgId).in("id", sorted);
  if (readError || data.length === 0) return ids.length === 1 ? "משאב אחד" : `${ids.length} משאבים`;
  return data.map((row) => row.name).join(", ");
}

/** The resources a meeting holds now that are not in `keep` (those a save lets go of). */
export async function unwantedMeetingResources(supabase: Client, orgId: string, meetingId: string, keep: string[]): Promise<string[] | null> {
  const { data, error } = await supabase.from("meeting_resources").select("resource_id").eq("organization_id", orgId).eq("meeting_id", meetingId);
  if (error) return null;
  return data.map((row) => row.resource_id).filter((id) => !keep.includes(id));
}

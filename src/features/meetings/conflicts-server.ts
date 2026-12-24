import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { calendarSettingsFromRow } from "@/features/calendar-days/holidays";
import { isTimeZone, readWorkingHours } from "@/features/profile/working-hours";
import type { Database } from "@/lib/database.types";

import { conflictReport, mergeConflictReports, type ConflictPerson, type ConflictReport, type Span } from "./conflicts";
import { serverLog } from "@/lib/log-server";

type Client = SupabaseClient<Database>;

type Check = {
  span: Span;
  // the organizer first, then the participants
  userIds: string[];
  // the meeting being edited or moved
  excludeId?: string | null;
  // the organization's zone
  timeZone: string;
  // CAL-10: the meeting's own buffers, which widen the time that must be free; a null one is its type's (typeId),
  // as the database fills it (trigger meetings_buffers)
  buffers?: { before: number | null; after: number | null };
  // CAL-08: the meeting's type
  typeId?: string | null;
};

/** The span with minutes added before and after. */
function widened(span: Span, before: number, after: number): Span {
  return {
    startsAt: new Date(Date.parse(span.startsAt) - before * 60_000).toISOString(),
    endsAt: new Date(Date.parse(span.endsAt) + after * 60_000).toISOString(),
  };
}

/**
 * What to warn about before a meeting is saved (CAL-05), or null. Busy times
 * come from public.meeting_busy(), which also counts meetings the user may not
 * see but names (id, title) only the ones they may read; names, working hours
 * and rest days are read with the user's session, so RLS decides.
 * The check is a warning: when it cannot be made (a read fails) it logs the
 * error, answers null, and the meeting is saved as before.
 */
export async function meetingConflicts(supabase: Client, orgId: string, { span, userIds, excludeId, timeZone, typeId, buffers }: Check): Promise<ConflictReport | null> {
  const ids = [...new Set(userIds.filter(Boolean))];
  if (ids.length === 0) return null;

  // CAL-10: the meeting's own buffers; one not given is the type's, read with the user's session (members read
  // the list); a type deleted meanwhile has none
  let before = buffers?.before ?? null;
  let after = buffers?.after ?? null;
  if (typeId && (before === null || after === null)) {
    const { data: type, error } = await supabase
      .from("meeting_types")
      .select("buffer_before_minutes, buffer_after_minutes")
      .eq("organization_id", orgId)
      .eq("id", typeId)
      .maybeSingle();
    if (error) {
      await serverLog("warn", "meetings.conflict_check_skipped", { org_id: orgId, code: error.code, error: error.message });
      return null;
    }
    before ??= type?.buffer_before_minutes ?? 0;
    after ??= type?.buffer_after_minutes ?? 0;
  }
  const busySpan = widened(span, before ?? 0, after ?? 0);

  const [busyRead, profilesRead, settingsRead, externalRead] = await Promise.all([
    supabase.rpc("meeting_busy", { p_org: orgId, p_users: ids, p_from: busySpan.startsAt, p_to: busySpan.endsAt, p_exclude: excludeId ?? null }),
    supabase.from("profiles").select("id, full_name, email, working_hours, timezone").in("id", ids),
    supabase.from("org_calendar_settings").select("rest_weekdays, holidays_rest, holiday_eves_rest, rest_occasions").eq("organization_id", orgId).maybeSingle(),
    // GAP-07 (owner (825) א): busy time in the people's external calendars (counted, never named)
    supabase.rpc("external_calendar_busy", { p_org: orgId, p_users: ids, p_from: busySpan.startsAt, p_to: busySpan.endsAt }),
  ]);
  // the external calendars only add to the warning: a read that fails is logged and the rest of the check stands
  if (externalRead.error) {
    await serverLog("warn", "meetings.external_busy_skipped", { org_id: orgId, code: externalRead.error.code });
  }
  // advisory: a check that cannot be made must not block the save, but it must show in the logs
  const readError = busyRead.error ?? profilesRead.error ?? settingsRead.error;
  if (readError) {
    await serverLog("warn", "meetings.conflict_check_skipped", { org_id: orgId, code: readError.code, error: readError.message });
    return null;
  }

  const profiles = new Map((profilesRead.data ?? []).map((row) => [row.id, row]));
  const people: ConflictPerson[] = ids.map((id) => {
    const profile = profiles.get(id);
    const zone = profile?.timezone;
    return {
      userId: id,
      name: profile?.full_name?.trim() || profile?.email || "משתמש",
      hours: profile ? readWorkingHours(profile.working_hours) : null,
      timeZone: isTimeZone(zone) ? zone : timeZone,
    };
  });

  const settings = calendarSettingsFromRow(settingsRead.data);

  return conflictReport({
    span,
    busySpan,
    people,
    busy: [
      ...(busyRead.data ?? []).map((r) => ({
        userId: r.user_id,
        meetingId: r.meeting_id,
        title: r.title,
        startsAt: r.starts_at,
        endsAt: r.ends_at,
        busyFrom: r.busy_from,
        busyTo: r.busy_to,
      })),
      ...(externalRead.error ? [] : (externalRead.data ?? [])).map((r) => ({
        userId: r.user_id,
        meetingId: null,
        title: null,
        startsAt: r.starts_at,
        endsAt: r.ends_at,
        external: true,
      })),
    ],
    excludeId,
    settings,
    timeZone,
  });
}

/**
 * CAL-09: the warning for a whole series: every meeting of it checked as one meeting is (its
 * own id left out when it exists already), merged into one report. A few at a time.
 * Known cost (review, 15 October 2026, accepted for now): one meeting_busy call per week, so a
 * 52-week series makes about 52 calls; a single call over the whole series would need a wider window.
 */
export async function seriesConflicts(
  supabase: Client,
  orgId: string,
  check: {
    spans: Array<{ span: Span; excludeId?: string | null }>;
    userIds: string[];
    timeZone: string;
    typeId?: string | null;
    buffers?: { before: number | null; after: number | null };
  },
): Promise<ConflictReport | null> {
  const reports: Array<ConflictReport | null> = [];
  for (let i = 0; i < check.spans.length; i += 8) {
    const slice = check.spans.slice(i, i + 8);
    reports.push(
      ...(await Promise.all(
        slice.map(({ span, excludeId }) =>
          meetingConflicts(supabase, orgId, { span, userIds: check.userIds, excludeId, timeZone: check.timeZone, typeId: check.typeId, buffers: check.buffers }),
        ),
      )),
    );
  }
  return mergeConflictReports(reports);
}

import "server-only";

import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import type { ExternalCalendarView } from "./model";

/** GAP-07: the person's own external calendars in this business (RLS: own rows only, never in a support session). */
export async function listMyExternalCalendars(orgId: string): Promise<ExternalCalendarView[]> {
  const supabase = await createClient();
  const rows = must(
    await supabase
      .from("external_calendars")
      .select("id, label, url_host, is_active, event_count, truncated, last_ok_at, last_pulled_at, last_error_code, fail_count, created_at, unread_events")
      .eq("organization_id", orgId)
      .order("created_at"),
    "external calendars",
  );
  return rows.map((r) => ({
    id: r.id,
    label: r.label,
    host: r.url_host,
    active: r.is_active,
    eventCount: r.event_count,
    truncated: r.truncated,
    lastOkAt: r.last_ok_at,
    lastPulledAt: r.last_pulled_at,
    errorCode: r.last_error_code,
    failCount: r.fail_count,
    createdAt: r.created_at,
    unreadEvents: r.unread_events,
  }));
}

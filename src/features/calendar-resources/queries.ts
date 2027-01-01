import "server-only";

import { cache } from "react";

import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { resourceKind, type CalendarResource } from "./model";

/** CAL-17: the business's rooms and equipment (every member reads them; RLS decides), in the list's order. */
export const listCalendarResources = cache(async (orgId: string): Promise<CalendarResource[]> => {
  const supabase = await createClient();
  const rows =
    must(
      await supabase
        .from("calendar_resources")
        .select("id, name, kind, is_active")
        .eq("organization_id", orgId)
        .order("position", { ascending: true })
        .order("name", { ascending: true })
        .order("id", { ascending: true }),
      "calendar_resources",
    ) ?? [];
  return rows.map((row) => ({ id: row.id, name: row.name, kind: resourceKind(row.kind), isActive: row.is_active }));
});

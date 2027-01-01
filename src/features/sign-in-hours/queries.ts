import "server-only";

import { readWorkingHours, type WorkingHours } from "@/features/profile/working-hours";
import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

/** USR-15: the business's sign-in hours, read with the user's session; null = no restriction. A failed read throws. */
export async function getSignInHours(orgId: string): Promise<WorkingHours | null> {
  const supabase = await createClient();
  const row = must(
    await supabase.from("org_sign_in_hours").select("hours").eq("organization_id", orgId).maybeSingle(),
    "sign-in hours",
  );
  return readWorkingHours(row?.hours ?? null);
}

export type BlockedByHours = { id: string; name: string; hours: WorkingHours | null; timeZone: string };

/** The caller's businesses closed to them by the sign-in hours right now (public.sign_in_hours_blocked_orgs). */
export async function listBlockedByHours(): Promise<BlockedByHours[]> {
  const supabase = await createClient();
  const data = must(await supabase.rpc("sign_in_hours_blocked_orgs"), "sign_in_hours_blocked_orgs");
  if (!Array.isArray(data)) return [];
  return data.flatMap((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const row = item as Record<string, unknown>;
    if (typeof row.id !== "string" || typeof row.name !== "string") return [];
    return [{
      id: row.id,
      name: row.name,
      hours: readWorkingHours(row.hours ?? null),
      timeZone: typeof row.time_zone === "string" ? row.time_zone : "Asia/Jerusalem",
    }];
  });
}

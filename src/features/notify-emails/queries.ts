import "server-only";

import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import type { NotifyEmailKind } from "./email";
import { notifyEmailKindsFromRow } from "./settings";

/** USR-02: the kinds the signed-in person gets by email in this business (RLS: own row only); no row = none. */
export async function getNotifyEmailKinds(orgId: string): Promise<NotifyEmailKind[]> {
  const supabase = await createClient();
  const row = must(
    await supabase.from("digest_settings").select("notify_email_kinds").eq("organization_id", orgId).maybeSingle(),
    "notify email kinds",
  );
  return notifyEmailKindsFromRow(row?.notify_email_kinds);
}

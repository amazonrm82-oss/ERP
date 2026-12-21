import "server-only";

import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { digestSettingsFromRow, type DigestSettings } from "./settings";

/** The signed-in person's own daily summary setting in this business (RLS: own row only); no row = off at 07:30. */
export async function getDigestSettings(orgId: string): Promise<DigestSettings> {
  const supabase = await createClient();
  const row = must(
    await supabase.from("digest_settings").select("enabled, send_at, stopped_by_link_at").eq("organization_id", orgId).maybeSingle(),
    "digest_settings",
  );
  return digestSettingsFromRow(row);
}

/** EML-04, owner (817) ב: whether the signed-in person asked not to get customers' email replies by email (no row = no). */
export async function getEmailReplyForwardOff(orgId: string): Promise<boolean> {
  const supabase = await createClient();
  const row = must(
    await supabase.from("digest_settings").select("email_reply_forward_off").eq("organization_id", orgId).maybeSingle(),
    "email reply forward off",
  );
  return row?.email_reply_forward_off === true;
}

import "server-only";

import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { readAutoReplyMenu, type AutoReplyOption } from "./auto-reply";

export type AutoReplySettings = { enabled: boolean; text: string | null; menu: AutoReplyOption[] };

/** WA-07: the business's automatic reply settings (members read the row; no row = off, the default text, no menu). */
export async function getAutoReplySettings(orgId: string): Promise<AutoReplySettings> {
  const supabase = await createClient();
  const rows = must(
    await supabase
      .from("org_message_settings")
      .select("whatsapp_auto_reply, whatsapp_auto_reply_text, whatsapp_auto_reply_menu")
      .eq("organization_id", orgId)
      .limit(1),
    "org_message_settings",
  );
  const row = rows[0];
  return {
    enabled: row?.whatsapp_auto_reply ?? false,
    text: row?.whatsapp_auto_reply_text ?? null,
    menu: readAutoReplyMenu(row?.whatsapp_auto_reply_menu),
  };
}

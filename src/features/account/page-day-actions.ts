"use server";

import { serverLog } from "@/lib/log-server";
import { isUuid } from "@/lib/paths";
import { createClient } from "@/lib/supabase/server";

/**
 * Owner answer (1043) ב: marks the caller as seen today in app.sign_in_days (public.record_page_day: a day row only,
 * never a sign-in). The database judges the person (active member of the business, not a support session, not a
 * background or API token, second step done). Never throws: a failure is one warning line with the code only.
 * Answers whether the browser may keep today's marker (false only when the call itself failed, so it is tried again).
 */
export async function recordPageDayAction(orgId: string): Promise<boolean> {
  if (!isUuid(orgId)) return true;
  try {
    const supabase = await createClient();
    const { error } = await supabase.rpc("record_page_day", { p_org: orgId });
    if (error) {
      await serverLog("warn", "account.page_day_record_failed", { code: error.code ?? "none" });
      return false;
    }
    return true;
  } catch {
    await serverLog("warn", "account.page_day_record_failed", { code: "thrown" }).catch(() => undefined);
    return false;
  }
}

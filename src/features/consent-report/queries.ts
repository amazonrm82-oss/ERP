import "server-only";

import { cache } from "react";

import { unstable_rethrow } from "next/navigation";

import { errorCode, must } from "@/lib/db-read";
import { serverLog } from "@/lib/log-server";
import { createClient } from "@/lib/supabase/server";

import { parseConsentAlerts, parseConsentReport, type ConsentAlerts, type ConsentReport } from "./model";

/** CNS-11: the business's report, read with the user's session (RLS decides; null for anyone but owners and admins). */
export async function getConsentReport(orgId: string, from: string, to: string): Promise<ConsentReport | null> {
  const supabase = await createClient();
  return parseConsentReport(must(await supabase.rpc("report_consents", { p_org: orgId, p_from: from, p_to: to }), "report_consents"));
}

/**
 * CNS-11: businesses with an abnormal unsubscribe or complaint rate (platform staff; counts only; the read is logged). A
 * failed read answers null and the dashboard hides the section (one redacted log line); it never breaks the page.
 */
export async function getConsentAlerts(days = 30): Promise<ConsentAlerts | null> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("platform_consent_alerts", { p_days: days });
    if (error) {
      await serverLog("warn", "consent_alerts.read_failed", { code: errorCode(error) });
      return null;
    }
    return parseConsentAlerts(data);
  } catch (error) {
    unstable_rethrow(error);
    await serverLog("warn", "consent_alerts.read_failed", { code: "shape" });
    return null;
  }
}

export type SendingHold = { held: boolean; reason: string | null; heldAt: string | null };

/** CNS-11: the platform's hold on one business's sending, as staff see it. */
export async function getPlatformSendingHold(orgId: string): Promise<SendingHold> {
  const supabase = await createClient();
  const data = must(await supabase.rpc("platform_sending_hold", { p_org: orgId }), "platform_sending_hold") as Record<string, unknown> | null;
  return {
    held: data?.held === true,
    reason: typeof data?.reason === "string" ? data.reason : null,
    heldAt: typeof data?.held_at === "string" ? data.held_at : null,
  };
}

/**
 * CNS-11: whether the platform holds this business's sending (a member's read: the state and since when only). Once per
 * request; a failed read shows no banner (the hold itself is enforced in the database).
 */
export const getSendingHoldQuiet = cache(async (orgId: string): Promise<{ held: boolean; since: string | null }> => {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("sending_hold_for", { p_org: orgId });
    const row = data as { held?: unknown; since?: unknown } | null;
    if (error || !row) return { held: false, since: null };
    return { held: row.held === true, since: typeof row.since === "string" ? row.since : null };
  } catch {
    return { held: false, since: null };
  }
});

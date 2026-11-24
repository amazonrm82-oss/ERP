import "server-only";

import { deviceLabel } from "@/features/account/devices";
import { serverLog } from "@/lib/log-server";
import type { createClient } from "@/lib/supabase/server";

type Client = Awaited<ReturnType<typeof createClient>>;

/**
 * USR-13: names the device of the session the client holds now ("Chrome ב-Windows"), from the browser's User-Agent, so the
 * device list can tell devices apart (Auth only sees our server, FXS-12). Only the short name is stored, never the
 * User-Agent. Called right after a sign-in and from the account page; it never throws and never changes the answer.
 */
export async function recordDeviceLabel(supabase: Client, userAgent: string | null): Promise<void> {
  const label = deviceLabel(userAgent);
  if (!label) return;
  try {
    const { error } = await supabase.rpc("account_session_label", { p_label: label });
    if (error) await serverLog("warn", "account.device_label_failed", { code: error.code ?? "none" });
  } catch {
    await serverLog("warn", "account.device_label_failed", { code: "thrown" });
  }
}

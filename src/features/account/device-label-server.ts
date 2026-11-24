import "server-only";

import { headers } from "next/headers";

import { deviceLabel } from "@/features/account/devices";
import { serverLog } from "@/lib/log-server";
import { createClient } from "@/lib/supabase/server";

type Client = Awaited<ReturnType<typeof createClient>>;

/**
 * USR-13: names the device of the session the client holds now ("Chrome ב-Windows"), from the browser's User-Agent, so the
 * device list can tell devices apart (Auth only sees our server, FXS-12). Only the short name is stored, never the
 * User-Agent. Called right after a sign-in and from the account page. Everything, the client and the request headers
 * included, is read inside the try: it never throws into the sign-in and never changes its answer.
 * Without `supabase` it makes the request's own client; without `userAgent` it reads the request's header.
 */
export async function recordDeviceLabel(supabase?: Client, userAgent?: string | null): Promise<void> {
  try {
    const label = deviceLabel(userAgent !== undefined ? userAgent : (await headers()).get("user-agent"));
    if (!label) return;
    const client = supabase ?? (await createClient());
    const { error } = await client.rpc("account_session_label", { p_label: label });
    if (error) await serverLog("warn", "account.device_label_failed", { code: error.code ?? "none" });
  } catch {
    await serverLog("warn", "account.device_label_failed", { code: "thrown" }).catch(() => undefined);
  }
}

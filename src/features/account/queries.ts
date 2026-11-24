import "server-only";

import { headers } from "next/headers";

import { recordDeviceLabel } from "@/features/account/device-label-server";
import { deviceLabel } from "@/features/account/devices";
import { createClient } from "@/lib/supabase/server";
import { must } from "@/lib/db-read";
import { needsSecondStep } from "@/lib/errors";

// USR-13: the address is never answered (021372); `label` is the device name our server stored when the session began
export type SessionItem = { id: string; createdAt: string; lastActiveAt: string; userAgent: string | null; label: string | null; isCurrent: boolean };

/** The device list, or why there is none: "second step needed" (RVW-13), or staff inside a support session (USR-13). */
export type SessionsResult = { ok: true; sessions: SessionItem[] } | { ok: false; reason: "second_step" | "support" };

export const SUPPORT_SESSION_HINT = "account:support_session";

export async function listMySessions(): Promise<SessionsResult> {
  const supabase = await createClient();
  const result = await supabase.rpc("my_sessions");
  if (result.error && needsSecondStep(result.error)) {
    return { ok: false, reason: "second_step" };
  }
  if (result.error?.code === "42501" && result.error.hint === SUPPORT_SESSION_HINT) {
    return { ok: false, reason: "support" };
  }
  const sessions = parseSessions(must(result, "my_sessions"));
  // a session made before USR-13 (or by a path that did not name it) gets this device's name now; shown at once
  const current = sessions.find((s) => s.isCurrent);
  if (current && !current.label) {
    const userAgent = (await headers()).get("user-agent");
    const label = deviceLabel(userAgent);
    if (label) {
      await recordDeviceLabel(supabase, userAgent);
      current.label = label;
    }
  }
  return { ok: true, sessions };
}

/** The rows of my_sessions(), shaped for the page. */
export function parseSessions(data: unknown): SessionItem[] {
  const rows = (Array.isArray(data) ? data : []) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    createdAt: String(r.created_at),
    lastActiveAt: String(r.last_active_at),
    userAgent: typeof r.user_agent === "string" ? r.user_agent : null,
    label: typeof r.label === "string" && r.label !== "" ? r.label : null,
    isCurrent: r.is_current === true,
  }));
}

/** How many unused backup codes the signed-in user has left (0 without two-step verification). */
export async function getRecoveryCodesLeft(): Promise<number> {
  const supabase = await createClient();
  const result = await supabase.rpc("mfa_recovery_codes_status");
  // RVW-13: a session that has not passed the second step is not told; it has
  // no codes to manage from here (the factor needs that step first anyway)
  if (result.error && needsSecondStep(result.error)) {
    return 0;
  }
  const data = must(result, "mfa_recovery_codes_status");
  const status = data && typeof data === "object" && !Array.isArray(data) ? data : {};
  return typeof status.remaining === "number" ? status.remaining : 0;
}

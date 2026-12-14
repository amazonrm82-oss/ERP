import "server-only";

import { serverLog } from "@/lib/log-server";

import { getAiAvailability, getAiEnabled } from "./queries";

/**
 * BIZ-06: whether the new-lead and new-contact pages offer "סריקת כרטיס": AI is on in the business and open on the
 * platform ((714) ב). A failed read hides the button (one redacted line); the database refuses a credit anyway.
 */
export async function cardScanOffered(orgId: string): Promise<boolean> {
  try {
    if (!(await getAiEnabled(orgId))) return false;
    return (await getAiAvailability()).inForce;
  } catch {
    await serverLog("warn", "ai.card_scan_offer_failed", { org_id: orgId });
    return false;
  }
}

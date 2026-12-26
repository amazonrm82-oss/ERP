import Link from "next/link";

import { HOLD_BANNER_TEXT } from "@/features/consent-report/model";
import { getSendingHoldQuiet } from "@/features/consent-report/queries";

import { sendingPauseSettingsPath } from "../paths";
import { pauseBannerText, pauseTimeText } from "../pause";
import { getSendingPauseQuiet } from "../queries";

/**
 * HEB-09: the line under the business header while automatic sending to customers is paused, for every member.
 * Self-contained (reads its own row, a failed read shows nothing), so the layout only places it.
 */
export async function SendingPauseBanner({ orgId, admin, timeZone }: { orgId: string; admin: boolean; timeZone: string }) {
  const [pause, hold] = await Promise.all([getSendingPauseQuiet(orgId), getSendingHoldQuiet(orgId)]);
  // CNS-11: the platform held the business's sending; the business cannot lift it, so no resume link
  if (hold.held) {
    const since = hold.since ? pauseTimeText(hold.since, timeZone) : "";
    return (
      <p role="status" className="border-b border-line bg-danger-soft px-4 py-2.5 text-sm break-words text-danger sm:px-6">
        {HOLD_BANNER_TEXT}
        {since ? ` (מאז ${since})` : ""}
      </p>
    );
  }
  const text = pauseBannerText(pause, pause.pausedAt ? pauseTimeText(pause.pausedAt, timeZone) || null : null);
  if (!text) return null;
  return (
    <p role="status" className="border-b border-line bg-warning-soft px-4 py-2.5 text-sm break-words text-warning sm:px-6">
      {text}{" "}
      {admin ? (
        <Link href={sendingPauseSettingsPath(orgId)} className="font-medium underline underline-offset-4">
          לחידוש השליחה
        </Link>
      ) : null}
    </p>
  );
}

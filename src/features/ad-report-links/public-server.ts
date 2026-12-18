import "server-only";

import { errorCode } from "@/lib/db-read";
import { keyedIpHash } from "@/lib/keyed-ip-hash";
import { RATE_LIMITED_PAGE_TEXT } from "@/lib/public-rate-limit";
import { createServiceClient } from "@/lib/supabase/service";

import { AD_REPORT_LINK_TOKEN, publicAdReportFrom, type PublicAdReport } from "./public";

// ADS-06 (owner (790) א, on CLAUDE.md hard rule 5's conditions: one function for service_role, numbers only, no names or ids):
// the shared lead quality report reads only through public.ad_report_public() (security definer, service_role only), which
// checks the token and answers the stored snapshot. No table is reached directly; no cookies, no visitor id. The sender's IP
// reaches the database only as the keyed hash of FXS-11 (scope "ads").

export type PublicAdReportState = PublicAdReport | "not-found" | "rate-limited" | "not-configured";

export const AD_REPORT_MESSAGES = {
  "not-found": "הקישור אינו זמין. ייתכן שפג תוקפו או שהוא בוטל. לקבלת קישור חדש פנו לעסק ששלח אותו.",
  "rate-limited": RATE_LIMITED_PAGE_TEXT,
  "not-configured": "הדוח אינו זמין כרגע.",
} as const;

/** The snapshot behind a link (a view: 120 per link and 60 per sender in 10 minutes). */
export async function getPublicAdReport(token: string, ip: string | null): Promise<PublicAdReportState> {
  if (!AD_REPORT_LINK_TOKEN.test(token)) return "not-found";
  const service = createServiceClient();
  if (!service) return "not-configured";
  const { data, error } = await service.rpc("ad_report_public", { p_token: token, p_ip_hash: keyedIpHash(ip, "ads") });
  if (error) {
    if (error.code === "P0002") return "not-found";
    throw new Error(`ad_report_public failed: ${errorCode(error)}`);
  }
  if (data && typeof data === "object" && !Array.isArray(data) && (data as { rate_limited?: unknown }).rate_limited === true) {
    return "rate-limited";
  }
  // OPS-02 review: a malformed answer is an error, never "not found" (which would count as a miss of the shared sender limit)
  const shaped = publicAdReportFrom(data);
  if (!shaped) throw new Error("ad_report_public answered an unexpected shape");
  return shaped;
}

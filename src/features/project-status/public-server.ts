import "server-only";

import { errorCode } from "@/lib/db-read";
import { keyedIpHash } from "@/lib/keyed-ip-hash";
import { RATE_LIMITED_PAGE_TEXT } from "@/lib/public-rate-limit";
import { createServiceClient } from "@/lib/supabase/service";

import { PROJECT_STATUS_TOKEN, publicProjectStatusFrom, type PublicProjectStatus } from "./public";

// PRJ-07 (owner (906) ב; CLAUDE.md hard rule 5's approved pattern for public secret-link pages): the customer's page of a
// project's status reads only through public.project_status_public() (security definer, service_role only), which checks
// the token and answers only what the page needs. No table is reached directly; no cookies, no visitor id. The sender's IP
// reaches the database only as the keyed hash of FXS-11 (scope "project").

export type PublicProjectStatusState = PublicProjectStatus | "not-found" | "rate-limited" | "not-configured";

export const PROJECT_STATUS_MESSAGES = {
  "not-found": "הקישור אינו זמין. ייתכן שהוא בוטל או שהוחלף בקישור חדש. לקבלת קישור פנו לעסק ששלח אותו.",
  "rate-limited": RATE_LIMITED_PAGE_TEXT,
  "not-configured": "עדכון הפרויקט אינו זמין כרגע.",
} as const;

const isRateLimited = (data: unknown) =>
  Boolean(data) && typeof data === "object" && !Array.isArray(data) && (data as { rate_limited?: unknown }).rate_limited === true;

/** The status behind a project's link (a view: 120 per link and 60 per sender in 10 minutes). */
export async function getPublicProjectStatus(token: string, ip: string | null): Promise<PublicProjectStatusState> {
  if (!PROJECT_STATUS_TOKEN.test(token)) return "not-found";
  const service = createServiceClient();
  if (!service) return "not-configured";
  const { data, error } = await service.rpc("project_status_public", { p_token: token, p_ip_hash: keyedIpHash(ip, "project") });
  if (error) {
    if (error.code === "P0002") return "not-found";
    throw new Error(`project_status_public failed: ${errorCode(error)}`);
  }
  if (isRateLimited(data)) return "rate-limited";
  // OPS-02 review: a malformed answer is an error, never "not found" (which would count as a miss of the shared sender limit)
  const shaped = publicProjectStatusFrom(data);
  if (!shaped) throw new Error("project_status_public answered an unexpected shape");
  return shaped;
}

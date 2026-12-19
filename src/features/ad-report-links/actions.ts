"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { INVALID_ARGS } from "@/lib/action-args";
import { actionContext } from "@/lib/action-context";
import { fail, ok, type ActionResult } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";
import { paths } from "@/lib/paths";
import { siteOrigin } from "@/lib/site-origin";

import { AD_REPORT_LINK_DAYS, AD_REPORT_LINK_TOKEN, publicAdReportPath, type AdReportLinkDays } from "./public";

// ADS-06: a shared snapshot of the lead quality report, with the user's session. The database decides who may (owners and
// admins of a writable business with the ad_platforms key) and reads the report under the caller's own rights.

const CANNOT = "רק בעלים או מנהל מערכת יכולים לשתף את הדוח.";
const writeError = (error: { code?: string; message?: string; hint?: string }) => (error.code === "42501" ? CANNOT : dbErrorMessage(error));
const reportPath = (orgId: string) => paths.report(orgId, "ad_performance");
const period = z.object({ from: z.string().datetime({ offset: true }), to: z.string().datetime({ offset: true }) });
const lifetime = z.number().refine((d): d is AdReportLinkDays => (AD_REPORT_LINK_DAYS as readonly number[]).includes(d));
const created = z.object({ token: z.string().regex(AD_REPORT_LINK_TOKEN), id: z.string().uuid() });

/**
 * A new link for the report's period (public.ad_report_link_create), living 30, 90 or 365 days (owner (799) ג). The address
 * is returned once: only its hash is kept.
 */
export async function createAdReportLinkAction(
  orgId: string,
  range: { from: string; to: string },
  days: AdReportLinkDays,
): Promise<ActionResult<{ url: string }>> {
  const parsed = period.safeParse(range);
  const life = lifetime.safeParse(days);
  if (!parsed.success || !life.success) return fail(INVALID_ARGS);
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.rpc("ad_report_link_create", {
    p_org: orgId,
    p_from: parsed.data.from,
    p_to: parsed.data.to,
    p_days: life.data,
  });
  if (error) return fail(writeError(error));
  const answer = created.safeParse(data);
  if (!answer.success) return fail("לא הצלחנו ליצור קישור. נסו שוב.");
  revalidatePath(reportPath(orgId));
  return ok({ url: `${await siteOrigin()}${publicAdReportPath(answer.data.token)}` });
}

/** Turns a link off; its page answers "not found" from now on. */
export async function revokeAdReportLinkAction(orgId: string, linkId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, linkId);
  if (!context.ok) return context;
  const { error } = await context.supabase.rpc("ad_report_link_revoke", { p_org: orgId, p_link: linkId });
  if (error) return fail(writeError(error));
  revalidatePath(reportPath(orgId));
  return ok();
}

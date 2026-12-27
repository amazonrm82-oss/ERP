"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { INVALID_ARGS } from "@/lib/action-args";
import { actionContext } from "@/lib/action-context";
import { fail, ok, type ActionResult } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";
import { siteOrigin } from "@/lib/site-origin";

import { AGENCY_REPORT_DAYS, AGENCY_REPORT_TOKEN, agencyReportPath, agencyReportsPath, publicAgencyReportPath, type AgencyReportDays } from "./public";

// CHN-02: the monthly report to a client, with the user's session. The database decides who may (owners and admins of a
// writable business with the agency_reports and ad_platforms keys) and reads the numbers under the caller's own rights.

const CANNOT = "רק בעלים או מנהל מערכת יכולים להכין ולאשר דוח חודשי.";
const writeError = (error: { code?: string; message?: string; hint?: string }) => (error.code === "42501" ? CANNOT : dbErrorMessage(error));
const monthArg = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-01$/);
const lifetime = z.number().refine((d): d is AgencyReportDays => (AGENCY_REPORT_DAYS as readonly number[]).includes(d));
const approved = z.object({ token: z.string().regex(AGENCY_REPORT_TOKEN), id: z.string().uuid() });

/** A new draft for a month (public.agency_report_create): a stored snapshot, no link yet. */
export async function createAgencyReportAction(orgId: string, month: string): Promise<ActionResult<{ id: string }>> {
  const parsed = monthArg.safeParse(month);
  if (!parsed.success) return fail(INVALID_ARGS);
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.rpc("agency_report_create", { p_org: orgId, p_month: parsed.data });
  if (error) return fail(writeError(error));
  const id = z.string().uuid().safeParse(data);
  if (!id.success) return fail("לא הצלחנו להכין את הדוח. נסו שוב.");
  revalidatePath(agencyReportsPath(orgId));
  return ok({ id: id.data });
}

/** The approval: the draft goes out, and its link is made and shown once (only its hash is kept). */
export async function approveAgencyReportAction(orgId: string, reportId: string, days: AgencyReportDays): Promise<ActionResult<{ url: string }>> {
  const life = lifetime.safeParse(days);
  if (!life.success) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, reportId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.rpc("agency_report_approve", { p_org: orgId, p_report: reportId, p_days: life.data });
  if (error) return fail(error.code === "P0002" ? "הדוח לא נמצא." : writeError(error));
  const answer = approved.safeParse(data);
  if (!answer.success) return fail("לא הצלחנו לאשר את הדוח. נסו שוב.");
  revalidatePath(agencyReportsPath(orgId));
  revalidatePath(agencyReportPath(orgId, reportId));
  return ok({ url: `${await siteOrigin()}${publicAgencyReportPath(answer.data.token)}` });
}

/** A draft set aside: it never goes out. */
export async function discardAgencyReportAction(orgId: string, reportId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, reportId);
  if (!context.ok) return context;
  const { error } = await context.supabase.rpc("agency_report_discard", { p_org: orgId, p_report: reportId });
  if (error) return fail(writeError(error));
  revalidatePath(agencyReportsPath(orgId));
  return ok();
}

/** An approved report's link turned off, for good; its page answers "not found" from now on. */
export async function revokeAgencyReportAction(orgId: string, reportId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, reportId);
  if (!context.ok) return context;
  const { error } = await context.supabase.rpc("agency_report_revoke", { p_org: orgId, p_report: reportId });
  if (error) return fail(writeError(error));
  revalidatePath(agencyReportsPath(orgId));
  revalidatePath(agencyReportPath(orgId, reportId));
  return ok();
}

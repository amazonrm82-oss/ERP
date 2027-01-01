import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { getProjectsAccess } from "@/features/projects/queries";
import type { Database } from "@/lib/database.types";
import { serverLog } from "@/lib/log-server";

import { matchingAutoTemplate, wonProjectAnswer, WON_PROJECT_FAILED } from "./won-project";

type Client = SupabaseClient<Database>;
type Failure = { error: { message: string; code?: string; hint?: string; details?: string } };

/**
 * DEAL-04 (owner 1112 א): what the close window needs for "פתיחת פרויקט", read with the user's session: whether the deal
 * has a project already, and the template that would open one by itself (its name, or null).
 */
export async function wonProjectState(supabase: Client, orgId: string, dealId: string): Promise<{ has: boolean; templateName: string | null; templateId: string | null } | Failure> {
  const [deal, projects, templates] = await Promise.all([
    supabase.from("deals").select("pipeline_id").eq("organization_id", orgId).eq("id", dealId).maybeSingle(),
    supabase.from("projects").select("id").eq("organization_id", orgId).eq("deal_id", dealId).limit(1),
    supabase
      .from("project_templates")
      .select("id, name, is_active, auto_on_won, auto_pipeline_id, created_at")
      .eq("organization_id", orgId)
      .eq("is_active", true)
      .eq("auto_on_won", true),
  ]);
  if (deal.error) return { error: deal.error };
  if (projects.error) return { error: projects.error };
  if (templates.error) return { error: templates.error };
  const match = matchingAutoTemplate(
    templates.data.map((t) => ({ id: t.id, name: t.name, isActive: t.is_active, autoOnWon: t.auto_on_won, autoPipelineId: t.auto_pipeline_id, createdAt: t.created_at })),
    deal.data?.pipeline_id ?? null,
  );
  return { has: projects.data.length > 0, templateName: match?.name ?? null, templateId: match?.id ?? null };
}

/**
 * DEAL-04: after the deal is won, a ticked "פתיחת פרויקט" asks public.project_create_for_won_deal (the user's session).
 * The database decides under a per-deal lock whether the deal holds ANY project (also one the closer cannot read, or a
 * template's automatic project made in the same save) and makes one only when it holds none, through project_create's own
 * rules. A matching template that did not open one (its opening failed) is used for the new project. Answers a line for
 * the window, or null.
 */
export async function openWonProject(supabase: Client, orgId: string, dealId: string, ticked: boolean): Promise<{ note: string | null; opened: boolean }> {
  if (!ticked) return { note: null, opened: false };
  const access = await getProjectsAccess(orgId);
  if (!access.on) return { note: null, opened: false };
  const state = await wonProjectState(supabase, orgId, dealId);
  if ("error" in state) {
    // RVW-277: the deal is already saved, so the window answers a note, never a failure; the code goes to the log
    await serverLog("error", "deal.won_project_state_failed", { code: state.error.code, org_id: orgId });
    return { note: WON_PROJECT_FAILED, opened: false };
  }
  const { data, error } = await supabase.rpc("project_create_for_won_deal", { p_org: orgId, p_deal: dealId, p_template: state.templateId });
  if (error) await serverLog("error", "deal.won_project_failed", { code: error.code, org_id: orgId });
  const answer = wonProjectAnswer(error ? null : data, state.templateName !== null);
  return { note: answer.note, opened: answer.opened };
}

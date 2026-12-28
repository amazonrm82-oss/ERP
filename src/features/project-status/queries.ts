import "server-only";

import { errorCode } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

export type ProjectStatusLinkStatus = { active: boolean; exists: boolean; createdAt: string | null; pagesOpen: boolean; feature: boolean };

/** PRJ-07: whether the project has a working status link (only for whoever may edit the project; else null). */
export async function getProjectStatusLink(orgId: string, projectId: string): Promise<ProjectStatusLinkStatus | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("project_status_link_status", { p_org: orgId, p_project: projectId });
  if (error) {
    if (error.code === "42501") return null;
    throw new Error(`project_status_link_status failed: ${errorCode(error)}`);
  }
  const value = data as { active?: unknown; exists?: unknown; created_at?: unknown; pages_open?: unknown; feature?: unknown } | null;
  return {
    active: value?.active === true,
    exists: value?.exists === true,
    createdAt: typeof value?.created_at === "string" ? value.created_at : null,
    pagesOpen: value?.pages_open === true,
    feature: value?.feature === true,
  };
}

/** PRJ-07: the note for the customer and when it was written (the project read under the person's RLS). */
export async function getCustomerNote(orgId: string, projectId: string): Promise<{ note: string | null; at: string | null }> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("projects")
    .select("customer_status_note, customer_status_note_at")
    .eq("organization_id", orgId)
    .eq("id", projectId)
    .maybeSingle();
  if (error) throw new Error(`customer note failed: ${errorCode(error)}`);
  return { note: data?.customer_status_note ?? null, at: data?.customer_status_note_at ?? null };
}

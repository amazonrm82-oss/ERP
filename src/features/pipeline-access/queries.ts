import "server-only";

import type { MembershipRole } from "@/lib/database.types";
import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import type { AccessLevel, PipelineAccessRule } from "./model";

/** PRM-04 (review H2): the pipelines marked restricted (their own mark, kept when the last rule goes). */
export async function listRestrictedPipelines(orgId: string): Promise<Set<string>> {
  const supabase = await createClient();
  const rows =
    must(await supabase.from("pipelines").select("id").eq("organization_id", orgId).eq("access_restricted", true), "restricted pipelines") ?? [];
  return new Set(rows.map((row) => row.id));
}

/** PRM-04: every rule of the business (every member reads them; RLS decides). */
export async function listPipelineAccess(orgId: string): Promise<PipelineAccessRule[]> {
  const supabase = await createClient();
  const rows =
    must(
      await supabase
        .from("pipeline_access")
        .select("id, pipeline_id, subject_kind, role, custom_role_id, user_id, level")
        .eq("organization_id", orgId)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true }),
      "pipeline access",
    ) ?? [];
  return rows.map((row) => ({
    id: row.id,
    pipelineId: row.pipeline_id,
    subjectKind: row.subject_kind as PipelineAccessRule["subjectKind"],
    role: row.role as MembershipRole | null,
    customRoleId: row.custom_role_id,
    userId: row.user_id,
    level: row.level as AccessLevel,
  }));
}

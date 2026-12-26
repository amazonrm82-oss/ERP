import "server-only";

import { listPipelines } from "@/features/deals/queries";
import { must } from "@/lib/db-read";
import { readAllPages } from "@/lib/paged-read";
import { createClient } from "@/lib/supabase/server";

import type { ChecklistItem } from "./move";

export type PlaybookStage = { id: string; name: string; kind: string; position: number };
export type PlaybookPipeline = { id: string; name: string; stages: PlaybookStage[] };

/** The live pipelines with their stages in order (the settings pages of PLB-01 and PLB-02). */
export async function listPlaybookPipelines(orgId: string): Promise<PlaybookPipeline[]> {
  const pipelines = await listPipelines(orgId);
  if (pipelines.length === 0) return [];
  const supabase = await createClient();
  const stages = must(
    await supabase
      .from("stages")
      .select("id, name, kind, position, pipeline_id")
      .eq("organization_id", orgId)
      .in("pipeline_id", pipelines.map((p) => p.id))
      .order("position")
      .order("id"),
    "stages",
  );
  return pipelines.map((p) => ({
    id: p.id,
    name: p.name,
    stages: stages.filter((s) => s.pipeline_id === p.id).map((s) => ({ id: s.id, name: s.name, kind: s.kind, position: s.position })),
  }));
}

/**
 * Every checklist item of the business, in order (at most 20 a stage). Paged past PostgREST's 1,000-row cap; an item of a
 * stage that later became won or lost stays stored and is simply not shown (the page lists open stages only).
 */
export async function listChecklistItems(orgId: string): Promise<ChecklistItem[]> {
  const supabase = await createClient();
  const { rows } = await readAllPages(async (from, to) =>
    must(
      await supabase
        .from("stage_checklist_items")
        .select("id, stage_id, label, is_required, position")
        .eq("organization_id", orgId)
        .order("stage_id")
        .order("position")
        .order("id")
        .range(from, to),
      "stage_checklist_items",
    ),
  );
  return rows.map((r) => ({ id: r.id, stageId: r.stage_id, label: r.label, isRequired: r.is_required, position: r.position }));
}

/** The deal card: its current stage's items and which of them the deal ticked. */
export async function getDealChecklist(orgId: string, dealId: string, stageId: string): Promise<{ items: ChecklistItem[]; ticked: string[] }> {
  const supabase = await createClient();
  const items = must(
    await supabase
      .from("stage_checklist_items")
      .select("id, stage_id, label, is_required, position")
      .eq("organization_id", orgId)
      .eq("stage_id", stageId)
      .order("position")
      .order("id"),
    "stage_checklist_items",
  );
  if (items.length === 0) return { items: [], ticked: [] };
  const checks = must(
    await supabase
      .from("deal_stage_checks")
      .select("item_id")
      .eq("organization_id", orgId)
      .eq("deal_id", dealId)
      .in("item_id", items.map((i) => i.id)),
    "deal_stage_checks",
  );
  return {
    items: items.map((r) => ({ id: r.id, stageId: r.stage_id, label: r.label, isRequired: r.is_required, position: r.position })),
    ticked: checks.map((c) => c.item_id),
  };
}

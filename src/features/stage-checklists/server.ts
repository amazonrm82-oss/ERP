import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { FieldDefinition } from "@/features/custom-fields/types";
import { orgHasFeature } from "@/features/settings/queries";
import type { Database } from "@/lib/database.types";

import { checklistDefinition, missingItems, movesForward, type ChecklistItem, type StageRef } from "./move";

type Client = SupabaseClient<Database>;

/**
 * PLB-01: per deal id, the required items of its current stage that it has not ticked, when the move to targetStageId takes
 * it forward (move.ts). Nothing while the plan lacks `stage_checklists`. Read with the user's session.
 */
export async function missingChecklist(
  supabase: Client,
  orgId: string,
  ids: string[],
  targetStageId: string,
): Promise<{ ok: true; missing: Map<string, FieldDefinition[]> } | { ok: false; error: unknown }> {
  const missing = new Map<string, FieldDefinition[]>();
  if (ids.length === 0 || !(await orgHasFeature(orgId, "stage_checklists"))) return { ok: true, missing };
  const deals = await supabase.from("deals").select("id, stage_id").eq("organization_id", orgId).in("id", ids.slice(0, 1000));
  if (deals.error) return { ok: false, error: deals.error };
  const stageIds = [...new Set([targetStageId, ...deals.data.map((deal) => deal.stage_id)])];
  const [stages, items] = await Promise.all([
    supabase.from("stages").select("id, pipeline_id, position, kind").eq("organization_id", orgId).in("id", stageIds),
    supabase.from("stage_checklist_items").select("id, stage_id, label, is_required, position").eq("organization_id", orgId).in("stage_id", stageIds),
  ]);
  if (stages.error) return { ok: false, error: stages.error };
  if (items.error) return { ok: false, error: items.error };
  const byId = new Map<string, StageRef>(stages.data.map((s) => [s.id, { id: s.id, pipelineId: s.pipeline_id, position: s.position, kind: s.kind }]));
  const list: ChecklistItem[] = items.data.map((i) => ({ id: i.id, stageId: i.stage_id, label: i.label, isRequired: i.is_required, position: i.position }));
  const target = byId.get(targetStageId);
  const moving = deals.data.filter((deal) => movesForward(byId.get(deal.stage_id), target) && list.some((item) => item.stageId === deal.stage_id && item.isRequired));
  if (moving.length === 0) return { ok: true, missing };
  const checks = await supabase
    .from("deal_stage_checks")
    .select("deal_id, item_id")
    .eq("organization_id", orgId)
    .in("deal_id", moving.map((deal) => deal.id));
  if (checks.error) return { ok: false, error: checks.error };
  for (const deal of moving) {
    const ticked = new Set(checks.data.filter((c) => c.deal_id === deal.id).map((c) => c.item_id));
    const items = missingItems(list, deal.stage_id, ticked);
    if (items.length > 0) missing.set(deal.id, items.map(checklistDefinition));
  }
  return { ok: true, missing };
}

/**
 * Saves the items a move ticked (already ticked ones are kept). The database judges the deal and the item. The ticks are
 * saved before the move's own update, so a move that then fails keeps them (they are true of the deal either way).
 */
export async function saveChecks(supabase: Client, orgId: string, dealId: string, itemIds: string[]): Promise<{ ok: true } | { ok: false; error: unknown }> {
  if (itemIds.length === 0) return { ok: true };
  const { error } = await supabase
    .from("deal_stage_checks")
    .upsert(itemIds.map((itemId) => ({ organization_id: orgId, deal_id: dealId, item_id: itemId })), { onConflict: "organization_id,deal_id,item_id", ignoreDuplicates: true });
  return error ? { ok: false, error } : { ok: true };
}

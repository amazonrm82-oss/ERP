import "server-only";

import { orgHasFeature } from "@/features/settings/queries";

import { getDealChecklist } from "../queries";
import { DealChecklistCard } from "./deal-checklist";

/** PLB-01: reads the deal's stage checklist (only while the plan holds the key and the stage has items). */
export async function DealChecklistSection({ orgId, dealId, stageId, stageName, canEdit }: { orgId: string; dealId: string; stageId: string; stageName: string; canEdit: boolean }) {
  if (!(await orgHasFeature(orgId, "stage_checklists"))) return null;
  const { items, ticked } = await getDealChecklist(orgId, dealId, stageId);
  if (items.length === 0) return null;
  return <DealChecklistCard orgId={orgId} dealId={dealId} stageName={stageName} items={items} ticked={ticked} canEdit={canEdit} />;
}

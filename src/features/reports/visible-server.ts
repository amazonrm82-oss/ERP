import "server-only";

import { seesBalances } from "@/features/balances/queries";
import { getCollectionAccess } from "@/features/collection/queries";
import { getOrgModules } from "@/features/modules/queries";
import { canViewCosts } from "@/features/permissions/keys";
import { getMyPermissions } from "@/features/permissions/queries";
import { orgHasFeature } from "@/features/settings/queries";
import type { MembershipRole } from "@/lib/database.types";

import { REPORTS, reportRoleAllows, type ReportDefinition } from "./definitions";

/**
 * The built-in reports this person sees in the index, by the same rules the index applies: costs (DLI-06), role (PKG-07,
 * ADS-06), balances (BAL-03), collection (COL-06), plan capability (QUO-17) and module (LEAD-08). Shared by the reports page
 * and AI-08's question in free language, so the model is never offered a report the person could not open.
 */
export async function visibleReports(orgId: string, role: MembershipRole | null): Promise<ReportDefinition[]> {
  const seesCosts = canViewCosts(role, await getMyPermissions(orgId));
  const balances = await seesBalances(orgId);
  const collection = (await getCollectionAccess(orgId)).canOpen;
  const features = [...new Set(REPORTS.flatMap((report) => (report.feature ? [report.feature] : [])))];
  const hasFeature = new Map(await Promise.all(features.map(async (key) => [key, await orgHasFeature(orgId, key)] as const)));
  const modules = await getOrgModules(orgId);
  return REPORTS.filter(
    (report) =>
      (!report.costs || seesCosts) &&
      reportRoleAllows(report, role) &&
      (!report.balances || balances) &&
      (!report.collection || collection) &&
      (!report.feature || hasFeature.get(report.feature) === true) &&
      (report.module !== "leads" || modules.leads) &&
      (report.module !== "tickets" || modules.tickets),
  );
}

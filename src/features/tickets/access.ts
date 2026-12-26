import "server-only";

import { cache } from "react";

import { getOrgModules } from "@/features/modules/queries";
import { orgHasFeature } from "@/features/settings/queries";

/**
 * TKT-01: tickets show while the plan has the `tickets` key AND the business switched the module on (off by default, as
 * orders). Off only hides screens; the database still refuses a new ticket without the key (hint feature:tickets).
 */
export const getTicketsAccess = cache(async (orgId: string): Promise<{ inPlan: boolean; on: boolean }> => {
  const [inPlan, modules] = await Promise.all([orgHasFeature(orgId, "tickets"), getOrgModules(orgId)]);
  return { inPlan, on: inPlan && modules.tickets };
});

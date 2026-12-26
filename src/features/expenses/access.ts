import "server-only";

import { cache } from "react";

import { getOrgModules } from "@/features/modules/queries";
import { canViewCosts } from "@/features/permissions/keys";
import { getMyPermissions } from "@/features/permissions/queries";
import { orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";

export type ExpensesAccess = {
  // the plan holds `expenses`
  inPlan: boolean;
  // the business switched the module on (org_modules.expenses_enabled)
  on: boolean;
  // the cost rights (app.can_view_costs): an expense is a cost, so only they read and write expenses
  seesCosts: boolean;
  // seesCosts in a writable business
  writer: boolean;
  // owners and admins manage the categories
  categoryAdmin: boolean;
};

/**
 * EXP-01 (owner (903) ג): expenses show while the plan has `expenses` AND the business switched the module on (off by
 * default, as orders), to whoever sees costs. Off only hides screens; the database refuses a new expense without the key
 * and every read without the cost rights.
 */
export const getExpensesAccess = cache(async (orgId: string): Promise<ExpensesAccess> => {
  const context = await getOrgContext(orgId);
  const [inPlan, modules, granted] = await Promise.all([orgHasFeature(orgId, "expenses"), getOrgModules(orgId), getMyPermissions(orgId)]);
  const seesCosts = canViewCosts(context.role, granted);
  return {
    inPlan,
    on: inPlan && modules.expenses,
    seesCosts,
    writer: seesCosts && context.canWrite,
    categoryAdmin: context.canWrite && (context.role === "owner" || context.role === "admin"),
  };
});

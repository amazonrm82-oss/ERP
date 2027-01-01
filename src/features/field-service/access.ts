import "server-only";

import { cache } from "react";

import { orgHasFeature } from "@/features/settings/queries";

/**
 * FSM-01 / FSM-02: the plan key `field_service` (off in every plan until the owner assigns it, owner (902) ב). Without it
 * the rows that exist stay readable and nothing new is written from these screens; the database refuses a write anyway
 * (hint feature:field_service).
 */
export const getFieldServiceAccess = cache(async (orgId: string): Promise<{ inPlan: boolean }> => ({
  inPlan: await orgHasFeature(orgId, "field_service"),
}));

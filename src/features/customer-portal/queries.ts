import "server-only";

import { errorCode } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import type { PortalCustomer } from "./link-actions";

export type PortalLinkStatus = { active: boolean; exists: boolean; createdAt: string | null; feature: boolean };

/** The customer's portal link, for the card (null = not an owner or admin who reads the customer: no card). */
export async function getPortalLinkStatus(orgId: string, customer: PortalCustomer): Promise<PortalLinkStatus | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("portal_link_status", {
    p_org: orgId,
    p_contact: customer.kind === "contact" ? customer.id : null,
    p_company: customer.kind === "company" ? customer.id : null,
  });
  if (error) {
    if (error.code === "42501") return null;
    throw new Error(`portal_link_status failed: ${errorCode(error)}`);
  }
  const value = data as { active?: unknown; exists?: unknown; created_at?: unknown; feature?: unknown } | null;
  return {
    active: value?.active === true,
    exists: value?.exists === true,
    createdAt: typeof value?.created_at === "string" ? value.created_at : null,
    feature: value?.feature === true,
  };
}

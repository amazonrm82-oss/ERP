import "server-only";

import { createClient } from "@/lib/supabase/server";

import { partnerOrgsFrom, partnersFrom, type Partner, type PartnerOrg } from "./partners";

/** CHN-04: every partner with its counts (every platform role); null when the read failed. */
export async function listPartners(): Promise<Partner[] | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_partners");
  if (error) return null;
  return partnersFrom(data);
}

/** CHN-04: the businesses one partner referred (logged as partner.read); null when the read failed. */
export async function listPartnerOrgs(partnerId: string): Promise<PartnerOrg[] | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_partner_orgs", { p_partner: partnerId });
  if (error) return null;
  return partnerOrgsFrom(data);
}

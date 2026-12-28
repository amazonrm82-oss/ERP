import "server-only";

import { createClient } from "@/lib/supabase/server";

import { partnerHomeFrom, type PartnerHome } from "./model";

/** CHN-04 (1005) ב: the signed-in person's partner rows (normally none or one); null when the read failed. */
export async function getPartnerHome(): Promise<PartnerHome[] | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("partner_home");
  if (error) return null;
  return partnerHomeFrom(data);
}

/** CHN-04 (1023) ב: whether the signed-in person is a linked partner (the account menu's link); a failed read = false. */
export async function isPartner(): Promise<boolean> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("is_partner");
  return !error && data === true;
}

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

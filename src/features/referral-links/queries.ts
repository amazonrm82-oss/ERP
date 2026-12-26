import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { parseReferralSummary, type ReferralSummary } from "./referral";

export type ReferralForm = { id: string; name: string; token: string };

/** RET-04: the contact's live link and counts, and the business's active web forms to point a link at (user's session). */
export async function getReferralCard(orgId: string, contactId: string): Promise<{ summary: ReferralSummary; forms: ReferralForm[] }> {
  const supabase = await createClient();
  const [summary, forms] = await Promise.all([
    supabase.rpc("referral_link_summary", { p_org: orgId, p_contact: contactId }),
    supabase.rpc("referral_forms", { p_org: orgId }),
  ]);
  return {
    summary: parseReferralSummary(must(summary, "referral_link_summary")),
    forms: (must(forms, "referral_forms") ?? []).map((f) => ({ id: f.id, name: f.name, token: f.token })),
  };
}

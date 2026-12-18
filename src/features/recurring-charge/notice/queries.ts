import "server-only";

import { cache } from "react";

import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

/**
 * SUB-08, owner (789) ב: whether the customer gets one service message with the provider's page to update the card after a
 * failed automatic recurring charge. Read with the user's session; no settings row = on (the database's default).
 */
export const getCardUpdateNotice = cache(async (orgId: string): Promise<boolean> => {
  const supabase = await createClient();
  const row = must(
    await supabase.from("org_document_settings").select("recurring_charge_customer_notice").eq("organization_id", orgId).maybeSingle(),
    "card update notice",
  );
  return row?.recurring_charge_customer_notice ?? true;
});

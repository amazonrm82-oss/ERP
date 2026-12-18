import "server-only";

import { createClient } from "@/lib/supabase/server";

import { adReportLinksFrom, type AdReportLink } from "./public";

/**
 * ADS-06: the business's shared report links that were not turned off (owners and admins; anyone else gets none). A failed
 * read answers null, so the card says so and never breaks the report.
 */
export async function listAdReportLinks(orgId: string): Promise<AdReportLink[] | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("ad_report_links_list", { p_org: orgId });
  if (error) return null;
  return adReportLinksFrom(data);
}

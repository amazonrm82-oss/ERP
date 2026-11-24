import "server-only";

import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import {
  BILLING_LIST_LIMIT,
  parseBillingBusinesses,
  parseBillingInvoices,
  parseBillingRequests,
  type BillingFilters,
  type Listing,
  type PlatformBillingBusiness,
  type PlatformBillingInvoice,
  type PlatformBillingRequest,
} from "./billing-screen";

// ADM-02: the platform billing screen's reads, with the staff member's own session (finance and the platform owner,
// aal2; each read is logged by the database). A malformed answer is null, shown as "could not read".

export async function listPlatformBillingRequests(f: BillingFilters): Promise<Listing<PlatformBillingRequest> | null> {
  const supabase = await createClient();
  return parseBillingRequests(
    must(
      await supabase.rpc("platform_billing_requests", { p_status: f.status, p_purpose: f.purpose, p_org: f.org, p_limit: BILLING_LIST_LIMIT }),
      "platform_billing_requests",
    ),
  );
}

export async function listPlatformBillingInvoices(f: BillingFilters): Promise<Listing<PlatformBillingInvoice> | null> {
  const supabase = await createClient();
  return parseBillingInvoices(
    must(
      await supabase.rpc("platform_billing_invoices", { p_status: f.invoiceStatus, p_org: f.org, p_limit: BILLING_LIST_LIMIT }),
      "platform_billing_invoices",
    ),
  );
}

export async function listPlatformBillingBusinesses(f: BillingFilters): Promise<Listing<PlatformBillingBusiness> | null> {
  const supabase = await createClient();
  return parseBillingBusinesses(
    must(await supabase.rpc("platform_billing_businesses", { p_state: f.state, p_limit: BILLING_LIST_LIMIT }), "platform_billing_businesses"),
  );
}

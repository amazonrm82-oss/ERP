import "server-only";

import { cache } from "react";

import { paymentProviderCode } from "@/features/payment-links/providers/select";
import { orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

// SUB-06..09: the automatic charge of one billing, read with the user's session (RLS: whoever reads the billing).

export type ChargeMethod = {
  enabled: boolean;
  last4: string | null;
  expMonth: number | null;
  expYear: number | null;
  savedAt: string | null;
  pageStatus: "pending" | "ready" | "failed" | "saved" | null;
  // the customer's page: read only for a payment recorder (review 7), null for anyone else
  pageUrl: string | null;
  pageAt: string | null;
};

export type ChargeRow = {
  id: string;
  cycleId: string;
  attempt: number;
  status: string;
  amountAgorot: number;
  runOn: string;
  errorCode: string | null;
  providerReported: string | null;
  closeOutcome: string | null;
  // SUB-08: the decline's handling (its next try, the notices, the task) is done
  failureHandled: boolean;
  createdAt: string;
};

export type AutoChargeAccess = {
  inPlan: boolean;
  // a payment provider is offered by this deployment (only the fake, never on the live site)
  providerReady: boolean;
  // owners and admins close an unrecorded charge
  canClose: boolean;
};

export const getAutoChargeAccess = cache(async (orgId: string): Promise<AutoChargeAccess> => {
  const [inPlan, context] = await Promise.all([orgHasFeature(orgId, "recurring_auto_charge"), getOrgContext(orgId)]);
  return {
    inPlan,
    providerReady: paymentProviderCode() !== null,
    canClose: context.canWrite && (context.role === "owner" || context.role === "admin"),
  };
});

const PAGE_STATUSES = new Set(["pending", "ready", "failed", "saved"]);

export async function getAutoCharge(
  orgId: string,
  billingId: string,
  paymentRecorder: boolean,
): Promise<{ method: ChargeMethod | null; charges: ChargeRow[] }> {
  const supabase = await createClient();
  const [methodRead, chargesRead, linkRead] = await Promise.all([
    supabase
      .from("recurring_charge_methods")
      .select("enabled, card_last4, card_exp_month, card_exp_year, card_saved_at, page_status, page_at")
      .eq("organization_id", orgId)
      .eq("billing_id", billingId)
      .maybeSingle(),
    supabase
      .from("recurring_charges")
      .select("id, cycle_id, attempt, status, amount_agorot, run_on, error_code, provider_reported, close_outcome, failure_handled_at, created_at")
      .eq("organization_id", orgId)
      .eq("billing_id", billingId)
      .order("created_at", { ascending: false })
      .order("id")
      .limit(50),
    // review 7: the page's address goes only to payment recorders (the database judges again)
    paymentRecorder ? supabase.rpc("recurring_charge_page_link", { p_org: orgId, p_billing: billingId }) : Promise.resolve({ data: null, error: null }),
  ]);
  const pageUrl = must(linkRead, "recurring charge page link");
  const row = must(methodRead, "recurring charge method");
  const method: ChargeMethod | null = row
    ? {
        enabled: row.enabled,
        last4: row.card_last4,
        expMonth: row.card_exp_month,
        expYear: row.card_exp_year,
        savedAt: row.card_saved_at,
        pageStatus: row.page_status && PAGE_STATUSES.has(row.page_status) ? (row.page_status as ChargeMethod["pageStatus"]) : null,
        pageUrl: typeof pageUrl === "string" ? pageUrl : null,
        pageAt: row.page_at,
      }
    : null;
  const charges = must(chargesRead, "recurring charges").map((c) => ({
    id: c.id,
    cycleId: c.cycle_id,
    attempt: c.attempt,
    status: c.status,
    amountAgorot: Number(c.amount_agorot),
    runOn: c.run_on,
    errorCode: c.error_code,
    providerReported: c.provider_reported,
    closeOutcome: c.close_outcome,
    failureHandled: c.failure_handled_at !== null,
    createdAt: c.created_at,
  }));
  return { method, charges };
}

/** The billing's contact's phone (for wa.me), read with the user's session; null when there is none or it is not read. */
export async function getCustomerPhone(orgId: string, contactId: string | null): Promise<string | null> {
  if (!contactId) return null;
  const supabase = await createClient();
  const row = must(await supabase.from("contacts").select("phone_e164").eq("organization_id", orgId).eq("id", contactId).maybeSingle(), "contact phone");
  return row?.phone_e164 ?? null;
}

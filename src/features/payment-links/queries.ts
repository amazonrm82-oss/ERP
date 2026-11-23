import "server-only";

import { cache } from "react";

import { canRecordPayments } from "@/features/permissions/keys";
import { getMyPermissions } from "@/features/permissions/queries";
import { orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import { quoteDepositLinkOf } from "./deposit-setting";
import { paymentProviderCode } from "./providers/select";
import { providerRefundState, type ProviderRefundState } from "./refund-state";

export type { ProviderRefundState } from "./refund-state";
import type { PaymentProviderCode } from "./providers/types";
import { effectiveLinkStatus, SOURCE_COLUMN, type PaymentLinkSource, type PaymentLinkStatus } from "./schema";

export type PaymentLinksAccess = {
  // LNK-01 (owner (270) (1) א): without a provider the whole feature is hidden
  provider: PaymentProviderCode | null;
  // the plan holds `payments` and `payment_links`
  inPlan: boolean;
  // whoever records payments (PAY-06), in a writable business
  canCreate: boolean;
};

/** Who sees and makes payment links here. The database decides again on every write. */
export const getPaymentLinksAccess = cache(async (orgId: string): Promise<PaymentLinksAccess> => {
  const provider = paymentProviderCode();
  if (!provider) return { provider: null, inPlan: false, canCreate: false };
  const [payments, links, context, granted] = await Promise.all([
    orgHasFeature(orgId, "payments"),
    orgHasFeature(orgId, "payment_links"),
    getOrgContext(orgId),
    getMyPermissions(orgId),
  ]);
  const inPlan = payments && links;
  return { provider, inPlan, canCreate: inPlan && context.canWrite && canRecordPayments(context.role, granted) };
});

export type PaymentLink = {
  id: string;
  amountAgorot: number;
  maxInstallments: number;
  expiresOn: string;
  title: string | null;
  provider: string;
  hostedUrl: string | null;
  status: PaymentLinkStatus;
  createdAt: string;
  // LNK-05 (review): the provider reported a failed payment attempt; the link stays pending
  failedAt: string | null;
};

/** The source's links, newest first (at most 50), read with the user's session (the source's own read rule). */
export async function listPaymentLinks(orgId: string, source: PaymentLinkSource): Promise<PaymentLink[]> {
  const supabase = await createClient();
  const rows = must(
    await supabase
      .from("payment_links")
      .select("id, amount_agorot, max_installments, expires_on, expires_at, title, provider, hosted_url, status, created_at, failed_at")
      .eq("organization_id", orgId)
      .eq(SOURCE_COLUMN[source.kind], source.id)
      .order("created_at", { ascending: false })
      .order("id")
      .limit(50),
    "payment_links",
  );
  const now = new Date();
  return rows.map((r) => ({
    id: r.id,
    amountAgorot: r.amount_agorot,
    maxInstallments: r.max_installments,
    expiresOn: r.expires_on,
    title: r.title,
    provider: r.provider,
    hostedUrl: r.hosted_url,
    status: effectiveLinkStatus(r.status, r.expires_at, now),
    createdAt: r.created_at,
    failedAt: r.failed_at,
  }));
}

/**
 * LNK-07: of these payments, the ones a payment link was paid with (read with the user's session), each with its provider
 * refund requests. Empty without a provider. Owners and admins only ask it.
 */
export async function listProviderRefundable(orgId: string, paymentIds: string[]): Promise<Map<string, ProviderRefundState>> {
  const out = new Map<string, ProviderRefundState>();
  if (paymentIds.length === 0 || !paymentProviderCode()) return out;
  const supabase = await createClient();
  const rows = must(
    await supabase
      .from("payment_links")
      .select("payment_id")
      .eq("organization_id", orgId)
      .eq("status", "paid")
      .not("provider_payment_id", "is", null)
      .in("payment_id", paymentIds.slice(0, 200)),
    "payment_links",
  );
  for (const row of rows) {
    if (!row.payment_id || out.has(row.payment_id)) continue;
    const data = must(await supabase.rpc("payment_link_refund_state", { p_org: orgId, p_payment: row.payment_id }), "payment_link_refund_state");
    out.set(row.payment_id, providerRefundState(data));
  }
  return out;
}

export type PaymentLinkRecipient = {
  // the customer's first name and number for wa.me (null = the person picks the chat)
  name: string | null;
  phoneE164: string | null;
  // the record the WhatsApp message is logged on: the source's contact, else its deal; null = not logged
  logOn: { kind: "contact" | "deal"; id: string } | null;
};

const SOURCE_TABLE = { quote: "quotes", order: "orders", document: "accounting_documents" } as const;

/**
 * LNK-06: whom a payment link of this source goes to by WhatsApp, read with the user's session: the source's contact (live
 * and readable), else its deal for the log only. A contact source is the contact itself.
 */
export async function getPaymentLinkRecipient(orgId: string, source: PaymentLinkSource): Promise<PaymentLinkRecipient> {
  const supabase = await createClient();
  let contactId: string | null = null;
  let dealId: string | null = null;
  if (source.kind === "contact") {
    contactId = source.id;
  } else {
    const row = must(
      await supabase.from(SOURCE_TABLE[source.kind]).select("contact_id, deal_id").eq("organization_id", orgId).eq("id", source.id).maybeSingle(),
      SOURCE_TABLE[source.kind],
    );
    contactId = row?.contact_id ?? null;
    dealId = row?.deal_id ?? null;
  }
  if (contactId) {
    const contact = must(
      await supabase.from("contacts").select("id, first_name, phone_e164").eq("organization_id", orgId).eq("id", contactId).is("deleted_at", null).maybeSingle(),
      "contacts",
    );
    if (contact) return { name: contact.first_name, phoneE164: contact.phone_e164, logOn: { kind: "contact", id: contact.id } };
  }
  if (dealId) {
    const deal = must(await supabase.from("deals").select("id").eq("organization_id", orgId).eq("id", dealId).is("deleted_at", null).maybeSingle(), "deals");
    if (deal) return { name: null, phoneE164: null, logOn: { kind: "deal", id: deal.id } };
  }
  return { name: null, phoneE164: null, logOn: null };
}

/** QUO-19 part two: whether an accepted quote's first schedule step gets a payment link automatically (with the user's session). */
export async function getQuoteDepositLinkSetting(orgId: string): Promise<boolean> {
  const supabase = await createClient();
  const row = must(
    await supabase.from("org_document_settings").select("quote_accept_deposit_link").eq("organization_id", orgId).maybeSingle(),
    "quote deposit link setting",
  );
  return quoteDepositLinkOf(row?.quote_accept_deposit_link);
}

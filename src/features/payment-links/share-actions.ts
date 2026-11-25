"use server";

import { z } from "zod";

import { getOrgContext } from "@/features/shell/queries";
import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { actionContext } from "@/lib/action-context";
import { fail, ok, type ActionResult } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";
import { formatMoney } from "@/lib/format";

import { getPaymentLinkRecipient, type PaymentLinkRecipient } from "./queries";
import { effectiveLinkStatus, PAYMENT_LINK_SOURCE_KINDS, SOURCE_COLUMN, type PaymentLinkSource, type PaymentLinkStatus } from "./schema";
import { sendablePayUrl } from "./share";

// MNY-02: a link just made from a debt row of "כסף שמחכה": whether its page is ready (the OPS-04 worker asks the provider
// for it, so it takes a moment), and then what LNK-06's copy and WhatsApp buttons need. Read with the user's session: the
// link is read under its source's rule (RLS), so another person's or another business's link is "not found".

export type PaymentLinkPage = {
  status: PaymentLinkStatus;
  // the page's https address once the provider made it; null while it is being made (or under the fake provider)
  url: string | null;
  amountText: string;
  businessName: string;
  recipient: PaymentLinkRecipient | null;
};

const sourceSchema = z.object({ kind: z.enum(PAYMENT_LINK_SOURCE_KINDS), id: z.guid() });

export async function paymentLinkPageAction(orgId: string, source: PaymentLinkSource, linkId: string): Promise<ActionResult<PaymentLinkPage>> {
  if (!validArg(sourceSchema, source)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, source.id, linkId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase
    .from("payment_links")
    .select("id, amount_agorot, expires_at, hosted_url, status")
    .eq("organization_id", orgId)
    .eq(SOURCE_COLUMN[source.kind], source.id)
    .eq("id", linkId)
    .maybeSingle();
  if (error) return fail(dbErrorMessage(error));
  if (!data) return fail("קישור התשלום לא נמצא.");
  const status = effectiveLinkStatus(data.status, data.expires_at);
  const url = status === "pending" ? sendablePayUrl(data.hosted_url) : null;
  const org = await getOrgContext(orgId);
  return ok({
    status,
    url,
    amountText: formatMoney(data.amount_agorot),
    businessName: org.org.name,
    recipient: url && org.canWrite ? await getPaymentLinkRecipient(orgId, source) : null,
  });
}

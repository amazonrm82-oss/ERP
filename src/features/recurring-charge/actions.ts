"use server";

import { randomUUID } from "node:crypto";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { paymentProviderCode } from "@/features/payment-links/providers/select";
import { recurringBillingPath } from "@/features/recurring-billing/paths";
import { actionContext } from "@/lib/action-context";
import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { fail, ok, type ActionResult } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";

// SUB-06..08. Every call goes with the user's session through the database's own functions, which judge the rights (a
// payment recorder; closing an unknown charge: owners and admins). The provider is never called from here: the worker makes
// the hosted page (a recurring.charge job), so no person's request reaches the provider.

const NOT_PERMITTED = "אין לך הרשאה לשנות את החיוב האוטומטי. רק מי שרושם תשלומים, בעסק פעיל ובחבילה שכוללת חיוב אוטומטי.";
const UNAVAILABLE = "אין כרגע ספק סליקה זמין לחיוב אוטומטי.";

function message(error: { code?: string; message?: string; hint?: string }): string {
  if (error.code === "42501") return NOT_PERMITTED;
  return dbErrorMessage(error);
}

/** SUB-07: asks for the provider's hosted card page; the worker makes it and the card shows its address when ready. */
export async function requestCardPageAction(orgId: string, billingId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, billingId);
  if (!context.ok) return context;
  const provider = paymentProviderCode();
  if (!provider) return fail(UNAVAILABLE);
  const { error } = await context.supabase.rpc("recurring_charge_setup_begin", {
    p_org: orgId,
    p_billing: billingId,
    p_key: randomUUID(),
    p_provider: provider,
  });
  if (error) return fail(message(error));
  revalidatePath(recurringBillingPath(orgId, billingId));
  return ok();
}

/** SUB-06: switch the billing's automatic charge on (a saved card that has not expired) or off. */
export async function setAutoChargeAction(orgId: string, billingId: string, enabled: unknown): Promise<ActionResult> {
  if (!validArg(z.boolean(), enabled)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, billingId);
  if (!context.ok) return context;
  const { error } = await context.supabase.rpc("recurring_charge_set_enabled", { p_org: orgId, p_billing: billingId, p_enabled: enabled });
  if (error) return fail(message(error));
  revalidatePath(recurringBillingPath(orgId, billingId));
  return ok();
}

/**
 * SUB-08 (review 1): "נגבה ידנית, לעצור ניסיונות". A payment recorder stops the automatic tries of a cycle collected by
 * hand, so the card is never charged again for it.
 */
export async function stopCycleChargesAction(orgId: string, billingId: string, cycleId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, billingId, cycleId);
  if (!context.ok) return context;
  const { error } = await context.supabase.rpc("recurring_charge_stop", { p_org: orgId, p_cycle: cycleId });
  if (error) return fail(message(error));
  revalidatePath(recurringBillingPath(orgId, billingId));
  return ok();
}

const outcomeArg = z.enum(["charged", "not_charged"]);

/** An unknown charge, closed by an owner or admin after checking at the provider (audited). */
export async function closeChargeAction(orgId: string, billingId: string, chargeId: string, outcome: unknown): Promise<ActionResult> {
  if (!validArg(outcomeArg, outcome)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, billingId, chargeId);
  if (!context.ok) return context;
  const { error } = await context.supabase.rpc("recurring_charge_close", { p_org: orgId, p_charge: chargeId, p_outcome: outcome });
  if (error) {
    if (error.code === "42501") return fail("רק בעלים ומנהלי מערכת סוגרים חיוב במצב לא ידוע.");
    return fail(message(error));
  }
  revalidatePath(recurringBillingPath(orgId, billingId));
  return ok();
}

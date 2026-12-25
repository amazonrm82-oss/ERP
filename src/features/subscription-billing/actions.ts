"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { getPlanUsage } from "@/features/settings/plan-usage";
import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { actionContext } from "@/lib/action-context";
import { fail, ok, type ActionResult } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";
import { paths } from "@/lib/paths";

import { exceedingQuotas, storageAddonGb, switchedOff, type Exceeding } from "./downgrade";
import { openBillingMethodPage } from "./method-server";
import { billingProviderCode } from "./providers/select";
import { quoteSchema, type BillingQuote } from "./summary";

// BIL-02..BIL-06 (owner (419) א): the billing screen's actions, with the owner's own session. Every rule lives in the
// database (public.billing_quote / billing_change_begin / billing_method_begin / billing_scheduled_cancel); a charge is made
// by the background worker, never in this request.

const choiceSchema = z.object({
  plan: z.string().regex(/^[a-z0-9_]{1,40}$/),
  cycle: z.enum(["monthly", "annual"]),
  seats: z.number().int().min(1).max(10_000),
});
const keySchema = z.guid();
const totalSchema = z.number().int().min(0);

const UNAVAILABLE = "התשלום מתוך המערכת עוד לא זמין. כדי לשנות חבילה, דברו איתנו.";
const planPath = (orgId: string) => `${paths.org(orgId)}/settings/plan`;

export type QuoteView = { quote: BillingQuote; exceeding: Exceeding[]; switchedOff: string[] };

/** What a choice would do and cost, with BIL-06's check of what a downgrade leaves over the new plan's quotas. */
export async function billingQuoteAction(orgId: string, choice: z.infer<typeof choiceSchema>): Promise<ActionResult<QuoteView>> {
  if (!validArg(choiceSchema, choice)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.rpc("billing_quote", { p_org: orgId, p_plan: choice.plan, p_cycle: choice.cycle, p_seats: choice.seats });
  if (error) return fail(dbErrorMessage(error));
  const parsed = quoteSchema.safeParse(data);
  if (!parsed.success) return fail(dbErrorMessage(null));
  const quote = parsed.data;
  if (!quote.allowed) return fail(dbErrorMessage({ code: "P0001", hint: "billing:owner", message: "billing" }));
  if ("refused" in quote) return fail(dbErrorMessage({ code: "P0001", hint: quote.refused, message: "billing" }));
  let exceeding: Exceeding[] = [];
  let off: string[] = [];
  if ("action" in quote && quote.action === "schedule") {
    const usage = await getPlanUsage(orgId);
    const keys = [quote.plan_key, ...(usage?.planKey ? [usage.planKey] : [])];
    const { data: plans, error: plansError } = await context.supabase.from("plans").select("key, limits, features").in("key", keys);
    if (plansError) return fail(dbErrorMessage(plansError));
    const target = plans?.find((row) => row.key === quote.plan_key);
    const current = usage?.planKey ? plans?.find((row) => row.key === usage.planKey) : null;
    if (target && usage && usage.planKey !== quote.plan_key) {
      // RVW-236: the storage add-on in force stays with the business and is added to the new plan's cap
      const { data: summary, error: summaryError } = await context.supabase.rpc("billing_summary", { p_org: orgId });
      if (summaryError) return fail(dbErrorMessage(summaryError));
      exceeding = exceedingQuotas(usage.usage, target.limits, { storage_gb: storageAddonGb(summary) });
      off = switchedOff(current?.features ?? null, target.features);
    } else if (usage) {
      // fewer seats: only the users quota can be over it
      exceeding = exceedingQuotas(usage.usage.filter((row) => row.key === "max_users"), { max_users: quote.seats });
    }
  }
  return ok({ quote, exceeding, switchedOff: off });
}

/** The owner confirms the change shown; the amount must still be the one shown. */
export async function billingChangeAction(
  orgId: string,
  key: string,
  choice: z.infer<typeof choiceSchema>,
  shownTotal: number,
): Promise<ActionResult<{ status: string }>> {
  if (!validArg(choiceSchema, choice) || !validArg(keySchema, key) || !validArg(totalSchema, shownTotal)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, key);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.rpc("billing_change_begin", {
    p_org: orgId,
    p_key: key,
    p_plan: choice.plan,
    p_cycle: choice.cycle,
    p_seats: choice.seats,
    p_shown_total: shownTotal,
  });
  if (error) return fail(dbErrorMessage(error));
  const status = data && typeof data === "object" && !Array.isArray(data) ? String((data as Record<string, unknown>).status ?? "") : "";
  revalidatePath(planPath(orgId));
  const message =
    status === "pending"
      ? "החיוב נשלח לספק הסליקה. החבילה תתעדכן כשהחיוב יעבור."
      : status === "scheduled"
        ? "השינוי ייכנס לתוקף בתחילת המחזור הבא."
        : status === "applied"
          ? "החבילה עודכנה."
          : "לא היה מה לשנות.";
  return ok({ status }, message);
}

/** BIL-03 (owner (461) ב): the provider's hosted page that saves (or replaces) the payment method, at the click. */
export async function billingMethodAction(orgId: string, key: string): Promise<ActionResult<{ status: string }>> {
  if (!validArg(keySchema, key)) return fail(INVALID_ARGS);
  if (!billingProviderCode()) return fail(UNAVAILABLE);
  const context = await actionContext(orgId, key);
  if (!context.ok) return context;
  const opened = await openBillingMethodPage(context.supabase, orgId, key);
  if (!opened.ok) return fail(dbErrorMessage(opened.error));
  revalidatePath(planPath(orgId));
  const message =
    opened.status === "saved"
      ? "אמצעי התשלום נשמר."
      : opened.status === "page_ready"
        ? "דף התשלום של ספק הסליקה מוכן. פתחו אותו מהקישור במסך."
        : opened.status === "failed"
          ? "לא הצלחנו לפתוח את דף התשלום של ספק הסליקה. נסו שוב בעוד כמה דקות."
          : "הבקשה כבר טופלה. רעננו את הדף.";
  if (opened.status === "failed") return fail(message);
  // delta review L1: saving a method cannot work now (no binding secret on our side)
  if (opened.status === "unavailable") return fail("שמירת אמצעי התשלום אינה זמינה כרגע. פנו לתמיכה.");
  return ok({ status: opened.status }, message);
}

export async function billingScheduledCancelAction(orgId: string): Promise<ActionResult> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const { error } = await context.supabase.rpc("billing_scheduled_cancel", { p_org: orgId });
  if (error) return fail(dbErrorMessage(error));
  revalidatePath(planPath(orgId));
  return ok();
}

/** BIL-10 (owner (494) ב): the owner cancels the subscription at the end of the paid period (no refund). */
export async function billingCancelAction(orgId: string): Promise<ActionResult> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const { error } = await context.supabase.rpc("billing_cancel_schedule", { p_org: orgId });
  if (error) return fail(dbErrorMessage(error));
  revalidatePath(planPath(orgId));
  return ok();
}

/** BIL-10: the owner withdraws the cancel before the paid period ends. */
export async function billingCancelWithdrawAction(orgId: string): Promise<ActionResult> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const { error } = await context.supabase.rpc("billing_cancel_withdraw", { p_org: orgId });
  if (error) return fail(dbErrorMessage(error));
  revalidatePath(planPath(orgId));
  return ok();
}

"use server";

import { revalidatePath } from "next/cache";

import { actionContext } from "@/lib/action-context";
import { INVALID_ARGS, booleanArg, validArg } from "@/lib/action-args";
import { fail, formValues, ok, FORM_INVALID, type ActionResult, type FormState } from "@/lib/action-result";
import type { Json } from "@/lib/database.types";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";

import {
  COMMISSION_BASES,
  COMMISSION_KINDS,
  PLAN_NAME_MAX,
  kindFitsBasis,
  monthStart,
  percentToBp,
  shekelsToAgorot,
  tiersOk,
  type CommissionBasis,
  type CommissionKind,
  type Tier,
} from "./model";
import { commissionsPath, commissionSettingsPath, commissionStatementPath } from "./paths";

// CMS-01 .. CMS-04. Every write goes through the user's session: RLS and the database's guards decide (owners and admins
// for plans, rules and members; owners, admins and the deal team's manager for splits; approval through its definer RPC).

const NAME_TAKEN = "כבר יש תוכנית עמלה בשם הזה. בחרו שם אחר.";

type PlanValues = {
  name: string;
  basis: CommissionBasis;
  kind: CommissionKind;
  rate_bp: number | null;
  fixed_agorot: number | null;
  tiers: Json | null;
};

function text(formData: FormData, key: string): string {
  const raw = formData.get(key);
  return typeof raw === "string" ? raw : "";
}

/** The plan's fields from its form; every refusal names the field. */
function readPlan(formData: FormData): { ok: true; values: PlanValues } | { ok: false; fieldErrors: Record<string, string> } {
  const fieldErrors: Record<string, string> = {};
  const name = text(formData, "name").trim().replace(/\s+/g, " ");
  if (name === "" || name.length > PLAN_NAME_MAX || /[\u0000-\u001f\u007f]/.test(name)) fieldErrors.name = `שם בין 1 ל-${PLAN_NAME_MAX} תווים.`;
  const basis = text(formData, "basis") as CommissionBasis;
  if (!COMMISSION_BASES.includes(basis)) fieldErrors.basis = "בחרו בסיס חישוב מהרשימה.";
  const kind = text(formData, "kind") as CommissionKind;
  if (!COMMISSION_KINDS.includes(kind)) fieldErrors.kind = "בחרו סוג עמלה מהרשימה.";
  else if (COMMISSION_BASES.includes(basis) && !kindFitsBasis(kind, basis)) fieldErrors.kind = "אחוז מהרווח וסכום קבוע לעסקה מחושבים רק על עסקאות שנסגרו.";
  let rate: number | null = null;
  let fixed: number | null = null;
  let tiers: Tier[] | null = null;
  if (kind === "percent_revenue" || kind === "percent_profit") {
    rate = percentToBp(text(formData, "rate"));
    if (rate === null) fieldErrors.rate = "אחוז בין 0 ל-100, עד שתי ספרות אחרי הנקודה.";
  } else if (kind === "fixed_per_deal") {
    fixed = shekelsToAgorot(text(formData, "fixed"));
    if (fixed === null) fieldErrors.fixed = "סכום בשקלים, 0 או יותר.";
  } else if (kind === "tiers") {
    const steps: Tier[] = [];
    let bad = false;
    for (let index = 0; index < 10; index += 1) {
      const from = text(formData, `tier_from_${index}`).trim();
      const pct = text(formData, `tier_rate_${index}`).trim();
      if (from === "" && pct === "") continue;
      const fromAgorot = index === 0 && from === "" ? 0 : shekelsToAgorot(from);
      const bp = percentToBp(pct);
      if (fromAgorot === null || bp === null) bad = true;
      else steps.push({ from_agorot: fromAgorot, rate_bp: bp });
    }
    if (bad || !tiersOk(steps)) fieldErrors.tiers = "המדרגה הראשונה מתחילה ב-0, וכל מדרגה מתחילה בסכום גבוה מהקודמת, עם אחוז בין 0 ל-100.";
    else tiers = steps;
  }
  if (Object.keys(fieldErrors).length > 0) return { ok: false, fieldErrors };
  return { ok: true, values: { name, basis, kind, rate_bp: rate, fixed_agorot: fixed, tiers: tiers as Json | null } };
}

function saveFailed(error: { code?: string } | null, fallback: string): string {
  if (error?.code === "23505") return NAME_TAKEN;
  return dbErrorMessage(error, fallback);
}

function revalidateCommissions(orgId: string) {
  revalidatePath(commissionSettingsPath(orgId));
  revalidatePath(commissionsPath(orgId), "layout");
}

export async function addCommissionPlanAction(orgId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const read = readPlan(formData);
  if (!read.ok) return fail(FORM_INVALID, { fieldErrors: read.fieldErrors, values: formValues(formData) });
  const { error } = await context.supabase.from("commission_plans").insert({ organization_id: orgId, ...read.values });
  if (error) return fail(saveFailed(error, "לא הצלחנו להוסיף את התוכנית. נסו שוב."), { values: formValues(formData) });
  revalidateCommissions(orgId);
  return ok();
}

export async function updateCommissionPlanAction(orgId: string, planId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, planId);
  if (!context.ok) return context;
  const read = readPlan(formData);
  if (!read.ok) return fail(FORM_INVALID, { fieldErrors: read.fieldErrors, values: formValues(formData) });
  const { data, error } = await context.supabase.from("commission_plans").update(read.values).eq("organization_id", orgId).eq("id", planId).select("id");
  if (error) return fail(saveFailed(error, "לא הצלחנו לשמור את התוכנית. נסו שוב."), { values: formValues(formData) });
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN, { values: formValues(formData) });
  revalidateCommissions(orgId);
  return ok();
}

export async function setCommissionPlanActiveAction(orgId: string, planId: string, isActive: boolean): Promise<ActionResult> {
  if (!validArg(booleanArg, isActive)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, planId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("commission_plans").update({ is_active: isActive === true }).eq("organization_id", orgId).eq("id", planId).select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidateCommissions(orgId);
  return ok();
}

/** Removing a plan takes its rules and assignments with it; approved statements keep the plan as it was. */
export async function deleteCommissionPlanAction(orgId: string, planId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, planId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("commission_plans").delete().eq("organization_id", orgId).eq("id", planId).select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidateCommissions(orgId);
  return ok();
}

/** A rate for a product or a category ("product:<id>" / "category:<id>") inside a percent plan of won deals. */
export async function addCommissionRuleAction(orgId: string, planId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, planId);
  if (!context.ok) return context;
  const target = /^(product|category):([0-9a-f-]{36})$/.exec(text(formData, "target"));
  const rate = percentToBp(text(formData, "rate"));
  const fieldErrors: Record<string, string> = {};
  if (!target) fieldErrors.target = "בחרו מוצר או קטגוריה.";
  if (rate === null) fieldErrors.rate = "אחוז בין 0 ל-100, עד שתי ספרות אחרי הנקודה.";
  if (!target || rate === null) return fail(FORM_INVALID, { fieldErrors, values: formValues(formData) });
  const row = {
    organization_id: orgId,
    plan_id: planId,
    product_id: target[1] === "product" ? target[2] : null,
    category_id: target[1] === "category" ? target[2] : null,
    rate_bp: rate,
  };
  const { error } = await context.supabase.from("commission_plan_rules").insert(row);
  if (error?.code === "23505") return fail("כבר יש תעריף לפריט הזה בתוכנית. מחקו אותו ונסו שוב.", { values: formValues(formData) });
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו להוסיף את התעריף. נסו שוב."), { values: formValues(formData) });
  revalidateCommissions(orgId);
  return ok();
}

export async function deleteCommissionRuleAction(orgId: string, ruleId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, ruleId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("commission_plan_rules").delete().eq("organization_id", orgId).eq("id", ruleId).select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidateCommissions(orgId);
  return ok();
}

/** A person's plan ("" = none). One plan per person: update and select back, insert when nothing changed. */
export async function setCommissionMemberAction(orgId: string, userId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, userId);
  if (!context.ok) return context;
  const planId = text(formData, "plan_id").trim();
  if (planId === "") {
    const { error } = await context.supabase.from("commission_plan_members").delete().eq("organization_id", orgId).eq("user_id", userId);
    if (error) return fail(dbErrorMessage(error));
    revalidateCommissions(orgId);
    return ok();
  }
  if (!/^[0-9a-f-]{36}$/.test(planId)) return fail("התוכנית שנבחרה אינה ברשימה.");
  const updated = await context.supabase.from("commission_plan_members").update({ plan_id: planId }).eq("organization_id", orgId).eq("user_id", userId).select("id");
  if (updated.error) return fail(dbErrorMessage(updated.error));
  if (updated.data.length === 0) {
    const { error } = await context.supabase.from("commission_plan_members").insert({ organization_id: orgId, plan_id: planId, user_id: userId });
    if (error) return fail(dbErrorMessage(error, "לא הצלחנו לשייך לתוכנית. נסו שוב."));
  }
  revalidateCommissions(orgId);
  return ok();
}

/** CMS-03: a person's share of a deal's commission (percent); a share of 0 removes it. */
export async function setCommissionSplitAction(orgId: string, dealId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  const context = await actionContext(orgId, dealId);
  if (!context.ok) return context;
  const userId = text(formData, "user_id").trim();
  const share = percentToBp(text(formData, "share"));
  const fieldErrors: Record<string, string> = {};
  if (!/^[0-9a-f-]{36}$/.test(userId)) fieldErrors.user_id = "בחרו משתמש מהרשימה.";
  if (share === null) fieldErrors.share = "אחוז בין 0 ל-100.";
  if (Object.keys(fieldErrors).length > 0 || share === null) return fail(FORM_INVALID, { fieldErrors, values: formValues(formData) });
  if (share === 0) {
    const { error } = await context.supabase.from("commission_splits").delete().eq("organization_id", orgId).eq("deal_id", dealId).eq("user_id", userId);
    if (error) return fail(dbErrorMessage(error));
  } else {
    const updated = await context.supabase
      .from("commission_splits")
      .update({ share_bp: share })
      .eq("organization_id", orgId)
      .eq("deal_id", dealId)
      .eq("user_id", userId)
      .select("id");
    if (updated.error) return fail(dbErrorMessage(updated.error), { values: formValues(formData) });
    if (updated.data.length === 0) {
      const { error } = await context.supabase.from("commission_splits").insert({ organization_id: orgId, deal_id: dealId, user_id: userId, share_bp: share });
      if (error) return fail(dbErrorMessage(error, "לא הצלחנו לשמור את החלוקה. נסו שוב."), { values: formValues(formData) });
    }
  }
  revalidatePath(`/o/${orgId}/deals/${dealId}`);
  return ok();
}

export async function deleteCommissionSplitAction(orgId: string, dealId: string, splitId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, dealId, splitId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("commission_splits").delete().eq("organization_id", orgId).eq("id", splitId).select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(`/o/${orgId}/deals/${dealId}`);
  return ok();
}

/** CMS-04: approve and lock one person's month (owners, admins, and the person's team manager but never their own). */
export async function approveCommissionStatementAction(orgId: string, userId: string, month: string): Promise<ActionResult> {
  const start = monthStart(month);
  if (!start) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, userId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.rpc("commission_statement_approve", { p_org: orgId, p_user: userId, p_month: start });
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לאשר את הדף. נסו שוב."));
  const answer = (data ?? {}) as { ok?: boolean; reason?: string };
  if (!answer.ok) {
    return fail(answer.reason === "no_plan" ? "לנציג אין תוכנית עמלה פעילה, ולכן אין מה לאשר." : "הדף של החודש הזה כבר אושר.");
  }
  revalidatePath(commissionStatementPath(orgId, userId, start));
  revalidatePath(commissionsPath(orgId), "layout");
  return ok();
}

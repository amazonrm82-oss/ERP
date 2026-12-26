"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { orderPath } from "@/features/orders/paths";
import { quotePath } from "@/features/quotes/paths";
import { actionContext } from "@/lib/action-context";
import { INVALID_ARGS, booleanArg, validArg } from "@/lib/action-args";
import { fail, formValues, invalid, ok, type ActionResult, type FormState } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";
import { pick } from "@/lib/validation";

import { couponsPath } from "./paths";
import { COUPON_FIELD_NAMES, couponSchema, documentKindSchema, type CouponDocumentKind } from "./schema";

// DSC-03: coupons, with the user's session; RLS, the table's trigger and the definer coupon_apply / coupon_remove decide.

const CANNOT = "אין לכם הרשאה לנהל קופונים. מנהלים בעלים, מנהלי מערכת ומי שקיבל הרשאה לערוך את הקטלוג.";
const writeError = (error: { code?: string; message?: string; hint?: string }) => {
  if (error.code === "42501") return CANNOT;
  if (error.code === "23505") return "יש כבר קופון עם הקוד הזה.";
  if (error.code === "23503") return "הקופון כבר נמצא בשימוש במסמכים, ולכן לא נמחק. אפשר לכבות אותו.";
  return dbErrorMessage(error);
};

/** A new coupon, or (couponId) a change of an existing one; the code is fixed once made. */
export async function saveCouponAction(orgId: string, couponId: string | null, _prev: FormState, formData: FormData): Promise<FormState> {
  if (couponId !== null && !validArg(z.guid(), couponId)) return fail(INVALID_ARGS);
  const context = couponId ? await actionContext(orgId, couponId) : await actionContext(orgId);
  if (!context.ok) return context;
  const parsed = couponSchema.safeParse(pick(formData, COUPON_FIELD_NAMES));
  if (!parsed.success) return invalid(parsed.error, formData);
  const { code, ...fields } = parsed.data;
  if (couponId) {
    const { data, error } = await context.supabase.from("coupons").update(fields).eq("organization_id", orgId).eq("id", couponId).select("id");
    if (error) return fail(writeError(error), { values: formValues(formData) });
    if (data.length === 0) return fail(CANNOT, { values: formValues(formData) });
  } else {
    const { error } = await context.supabase.from("coupons").insert({ organization_id: orgId, code, ...fields });
    if (error) return fail(writeError(error), { values: formValues(formData) });
  }
  revalidatePath(couponsPath(orgId));
  return ok(undefined, couponId ? "הקופון עודכן." : "הקופון נוצר.");
}

export async function setCouponActiveAction(orgId: string, couponId: string, active: unknown): Promise<ActionResult> {
  if (!validArg(booleanArg, active)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, couponId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("coupons").update({ is_active: active }).eq("organization_id", orgId).eq("id", couponId).select("id");
  if (error) return fail(writeError(error));
  if (data.length === 0) return fail(CANNOT);
  revalidatePath(couponsPath(orgId));
  return ok();
}

export async function deleteCouponAction(orgId: string, couponId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, couponId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("coupons").delete().eq("organization_id", orgId).eq("id", couponId).select("id");
  if (error) return fail(writeError(error));
  if (data.length === 0) return fail(CANNOT);
  revalidatePath(couponsPath(orgId));
  return ok();
}

const pageOf = (orgId: string, kind: CouponDocumentKind, id: string) => (kind === "quote" ? quotePath(orgId, id) : orderPath(orgId, id));
const applyError = (error: { code?: string; message?: string; hint?: string }) =>
  error.code === "42501" ? "אין לכם הרשאה לערוך את המסמך." : dbErrorMessage(error);

/** Puts a code's discount on a draft quote or order (public.coupon_apply). */
export async function applyCouponAction(orgId: string, kind: unknown, documentId: string, _prev: FormState, formData: FormData): Promise<FormState> {
  if (!validArg(documentKindSchema, kind)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, documentId);
  if (!context.ok) return context;
  const code = String(formData.get("code") ?? "").trim();
  if (code === "" || code.length > 40) return fail("יש להזין קוד.", { fieldErrors: { code: "יש להזין קוד." }, values: formValues(formData) });
  const { error } = await context.supabase.rpc("coupon_apply", { p_org: orgId, p_kind: kind, p_document: documentId, p_code: code });
  if (error) return fail(applyError(error), { fieldErrors: { code: applyError(error) }, values: formValues(formData) });
  revalidatePath(pageOf(orgId, kind, documentId));
  return ok(undefined, "הקופון נכנס להנחה על המסמך.");
}

export async function removeCouponAction(orgId: string, kind: unknown, documentId: string): Promise<ActionResult> {
  if (!validArg(documentKindSchema, kind)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, documentId);
  if (!context.ok) return context;
  const { error } = await context.supabase.rpc("coupon_remove", { p_org: orgId, p_kind: kind, p_document: documentId });
  if (error) return fail(applyError(error));
  revalidatePath(pageOf(orgId, kind, documentId));
  return ok();
}

import "server-only";

import { canEditCatalog } from "@/features/permissions/keys";
import { getMyPermissions } from "@/features/permissions/queries";
import { orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import type { CouponDocumentKind } from "./schema";

export type Coupon = {
  id: string;
  code: string;
  name: string;
  discountBp: number | null;
  discountAgorot: number | null;
  validFrom: string | null;
  validTo: string | null;
  maxUses: number | null;
  isActive: boolean;
  note: string | null;
  uses: number;
};

/** DSC-03: who writes coupons: owners, admins and catalog editors, in a writable business. */
export async function getCouponsAccess(orgId: string): Promise<{ inPlan: boolean; canWrite: boolean; discounts: boolean }> {
  const [context, inPlan, discounts] = await Promise.all([getOrgContext(orgId), orgHasFeature(orgId, "coupons"), orgHasFeature(orgId, "discounts")]);
  const canWrite = context.canWrite && canEditCatalog(context.role, await getMyPermissions(orgId));
  return { inPlan, canWrite, discounts };
}

export async function listCoupons(orgId: string): Promise<Coupon[]> {
  const supabase = await createClient();
  const [rows, counts] = await Promise.all([
    supabase
      .from("coupons")
      .select("id, code, name, discount_bp, discount_agorot, valid_from, valid_to, max_uses, is_active, note")
      .eq("organization_id", orgId)
      .order("code"),
    supabase.rpc("coupon_use_counts", { p_org: orgId }),
  ]);
  const uses = (must(counts, "coupon uses") ?? {}) as Record<string, number>;
  return must(rows, "coupons").map((row) => ({
    id: row.id,
    code: row.code,
    name: row.name,
    discountBp: row.discount_bp,
    discountAgorot: row.discount_agorot === null ? null : Number(row.discount_agorot),
    validFrom: row.valid_from,
    validTo: row.valid_to,
    maxUses: row.max_uses,
    isActive: row.is_active,
    note: row.note,
    uses: Number(uses[row.id] ?? 0),
  }));
}

/** The coupon a document carries (code and name), read with the user's session; null when none or not readable. */
export async function documentCoupon(orgId: string, kind: CouponDocumentKind, documentId: string): Promise<{ code: string; name: string } | null> {
  const supabase = await createClient();
  const doc = must(
    kind === "quote"
      ? await supabase.from("quotes").select("coupon_id").eq("organization_id", orgId).eq("id", documentId).maybeSingle()
      : await supabase.from("orders").select("coupon_id").eq("organization_id", orgId).eq("id", documentId).maybeSingle(),
    "document coupon",
  );
  if (!doc?.coupon_id) return null;
  const coupon = must(await supabase.from("coupons").select("code, name").eq("organization_id", orgId).eq("id", doc.coupon_id).maybeSingle(), "coupon");
  return coupon ? { code: coupon.code, name: coupon.name } : null;
}

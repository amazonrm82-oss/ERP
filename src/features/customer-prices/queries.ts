import "server-only";

import { canEditCatalog } from "@/features/permissions/keys";
import { getMyPermissions } from "@/features/permissions/queries";
import { orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { must } from "@/lib/db-read";
import { createClient } from "@/lib/supabase/server";

import type { CustomerSubject } from "./schema";

export type CustomerPriceRow = {
  id: string;
  productId: string;
  productName: string | null;
  vatKind: string | null;
  priceAgorot: number;
  priceIncludesVat: boolean;
  validFrom: string | null;
  validTo: string | null;
  note: string | null;
};

export type CustomerPricesAccess = { inPlan: boolean; canWrite: boolean };

/** PL-04: who writes special prices: owners, admins and catalog editors (app.can_edit_catalog), in a writable business. */
export async function getCustomerPricesAccess(orgId: string): Promise<CustomerPricesAccess> {
  const [context, inPlan] = await Promise.all([getOrgContext(orgId), orgHasFeature(orgId, "customer_prices")]);
  if (!context.role) return { inPlan, canWrite: false };
  const canWrite = context.canWrite && canEditCatalog(context.role, await getMyPermissions(orgId));
  return { inPlan, canWrite };
}

/** The special prices of a contact or company, read with the user's session (RLS decides), by product name. */
export async function listCustomerPrices(orgId: string, subject: CustomerSubject): Promise<CustomerPriceRow[]> {
  const supabase = await createClient();
  const rows = must(
    await supabase
      .from("customer_prices")
      .select("id, product_id, price_agorot, price_includes_vat, valid_from, valid_to, note")
      .eq("organization_id", orgId)
      .eq(subject.kind === "contact" ? "contact_id" : "company_id", subject.id)
      .order("created_at")
      .order("id")
      .limit(500),
    "customer_prices",
  );
  const ids = [...new Set(rows.map((row) => row.product_id))];
  const products =
    ids.length === 0
      ? []
      : must(await supabase.from("products").select("id, name, vat_kind").eq("organization_id", orgId).in("id", ids), "products");
  return rows
    .map((row) => {
      const product = products.find((p) => p.id === row.product_id);
      return {
        id: row.id,
        productId: row.product_id,
        productName: product?.name ?? null,
        vatKind: product?.vat_kind ?? null,
        priceAgorot: Number(row.price_agorot),
        priceIncludesVat: row.price_includes_vat,
        validFrom: row.valid_from,
        validTo: row.valid_to,
        note: row.note,
      };
    })
    .sort((a, b) => (a.productName ?? "").localeCompare(b.productName ?? "", "he"));
}

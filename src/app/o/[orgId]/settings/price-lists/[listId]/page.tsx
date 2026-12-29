import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { BackIcon } from "@/components/ui/icons";
import { ApprovalCard } from "@/features/approvals/components/quote-approval-card";
import { DeletePriceList } from "@/features/price-lists/components/delete-price-list";
import { PriceListForm } from "@/features/price-lists/components/price-list-form";
import { PriceListLineForm } from "@/features/price-lists/components/price-list-line-form";
import { PriceListLines } from "@/features/price-lists/components/price-list-lines";
import { PriceListStatusBadge } from "@/features/price-lists/components/price-list-status";
import { priceListsPath } from "@/features/price-lists/paths";
import { getPriceList, listPriceListLines, listPricingProducts } from "@/features/price-lists/queries";
import { validityText } from "@/features/price-lists/status";
import { PRICE_LISTS_NOT_IN_PLAN, priceHeading } from "@/features/price-lists/schema";
import { isOfferable } from "@/features/products/schema";
import { orgHasFeature } from "@/features/settings/queries";
import { canEditCatalog } from "@/features/permissions/keys";
import { getMyPermissions } from "@/features/permissions/queries";
import { getOrgContext } from "@/features/shell/queries";
import { documentVatRateBp } from "@/features/tax/calc";
import { getPricesIncludeVat, getTaxSettings, getVatRates } from "@/features/tax/queries";
import { documentVat } from "@/features/tax/rates";
import { chargesVat } from "@/features/tax/status";
import { zoneDate } from "@/lib/format";
import { isUuid } from "@/lib/paths";

export const metadata: Metadata = { title: "מחירון" };

type Props = { params: Promise<{ orgId: string; listId: string }> };

/**
 * PL-01, PL-02: one price list and its prices. Everyone reads it; owners and admins of a writable
 * organization edit it, add and remove prices, and remove the list.
 */
export default async function PriceListPage({ params }: Props) {
  const { orgId, listId } = await params;
  const { org, role, canWrite } = await getOrgContext(orgId);
  if (!isUuid(listId)) notFound();
  const list = await getPriceList(orgId, listId);
  if (!list) notFound();
  // PRM-01: a member with the catalog permission edits too
  const editable = canEditCatalog(role, await getMyPermissions(orgId)) && canWrite;
  const [lines, inPlan, businessIncludesVat, tax, rates] = await Promise.all([
    listPriceListLines(orgId, list.id),
    orgHasFeature(orgId, "price_lists"),
    getPricesIncludeVat(orgId),
    getTaxSettings(orgId),
    getVatRates(),
  ]);
  const products = await listPricingProducts(orgId, lines.map((line) => line.productId));
  const byId = new Map(products.map((product) => [product.id, product]));
  const today = zoneDate(new Date(), org.timeZone);
  // today's rate, as a document of today would use it (0 = no VAT, null = not known)
  const rateBp = documentVatRateBp(documentVat(chargesVat(tax.vatStatus, tax.otherChargesVat), rates, today));

  return (
    <div className="space-y-5">
      <div>
        <Link href={priceListsPath(orgId)} className="mb-2 inline-flex items-center gap-1 text-sm text-ink-soft hover:text-ink">
          <BackIcon className="size-4" />
          כל המחירונים
        </Link>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h1 className="min-w-0 text-2xl font-semibold leading-tight break-words">{list.name}</h1>
          {editable ? <DeletePriceList orgId={orgId} listId={list.id} name={list.name} /> : null}
        </div>
        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-md text-ink-soft">
          <PriceListStatusBadge list={list} today={today} />
          <span>{validityText(list)}</span>
        </p>
      </div>

      {/* owner (575) ב: a discounted list is approved once, for the list */}
      <ApprovalCard orgId={orgId} type="price_list" id={list.id} />

      <Card aria-labelledby="price-list-lines-title">
        <CardHeader
          id="price-list-lines-title"
          title={`מחירים במחירון (${lines.length})`}
          // owner, 13 October 2026: the heading says how the list's prices are typed
          action={<span className="text-sm font-medium text-ink-soft">{priceHeading(list.pricesIncludeVat)}</span>}
        />
        {lines.length > 0 ? (
          <PriceListLines
            orgId={orgId}
            listId={list.id}
            lines={lines}
            products={byId}
            editable={editable}
            pricesIncludeVat={list.pricesIncludeVat}
            rateBp={rateBp}
          />
        ) : (
          <CardBody>
            <p className="text-md text-ink-soft">עוד אין מחירים במחירון הזה. כל המוצרים נמכרים בו במחיר שבמוצר.</p>
          </CardBody>
        )}
        {!inPlan ? (
          <CardBody className="border-t border-line">
            <p role="status" className="rounded-md bg-warning-soft px-3 py-2.5 text-sm text-warning">
              {PRICE_LISTS_NOT_IN_PLAN}
            </p>
          </CardBody>
        ) : editable ? (
          <CardBody className="border-t border-line">
            <h3 className="mb-3 text-md font-semibold">הוספת מחיר</h3>
            <PriceListLineForm orgId={orgId} listId={list.id} products={products.filter(isOfferable)} pricesIncludeVat={list.pricesIncludeVat} />
          </CardBody>
        ) : null}
      </Card>

      {editable ? (
        <Card aria-labelledby="price-list-edit-title">
          <CardHeader id="price-list-edit-title" title="פרטי המחירון" />
          <CardBody>
            <PriceListForm
              orgId={orgId}
              list={list}
              timeZone={org.timeZone}
              businessIncludesVat={businessIncludesVat}
              locked={lines.length > 0}
            />
          </CardBody>
        </Card>
      ) : null}
    </div>
  );
}

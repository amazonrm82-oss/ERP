import type { Metadata } from "next";

import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { TagIcon } from "@/components/ui/icons";
import { CouponActiveButton, CouponButton, DeleteCouponButton } from "@/features/coupons/components/coupon-forms";
import { couponDiscountText } from "@/features/coupons/display";
import { getCouponsAccess, listCoupons } from "@/features/coupons/queries";
import { COUPONS_NOT_IN_PLAN } from "@/features/coupons/schema";
import { priceInput } from "@/features/price-lists/display";
import { validityText } from "@/features/price-lists/status";
import { formatNumber } from "@/lib/format";

export const metadata: Metadata = { title: "קופונים" };

type Props = { params: Promise<{ orgId: string }> };

/**
 * DSC-03: the business's coupons (discount codes). Every member reads them; owners, admins and catalog editors of a
 * writable business whose plan holds `coupons` add and change them; switching one off and removing an unused one need no
 * plan. A code is used on a draft quote or order, as its document discount.
 */
export default async function CouponsPage({ params }: Props) {
  const { orgId } = await params;
  const [access, coupons] = await Promise.all([getCouponsAccess(orgId), listCoupons(orgId)]);
  const editable = access.canWrite && access.inPlan;
  return (
    <div className="space-y-4">
      <Card aria-labelledby="coupons-title">
        <CardHeader id="coupons-title" title="קופונים וקודי הנחה" action={editable ? <CouponButton orgId={orgId} initial={null} /> : null} />
        <CardBody className="space-y-2 text-md text-ink-soft">
          <p>קופון הוא קוד שנותנים ללקוח. כשמזינים אותו בטיוטה של הצעת מחיר או הזמנה, ההנחה שלו נכנסת כהנחה על המסמך.</p>
          <p>הנחה מעל התקרה של התפקיד צריכה אישור לפני השליחה, כמו כל הנחה. קופון שכבר נמצא במסמכים לא נמחק: מכבים אותו.</p>
          {!access.inPlan ? <p className="text-ink">{COUPONS_NOT_IN_PLAN}</p> : null}
        </CardBody>
      </Card>
      {coupons.length === 0 ? (
        <Card>
          <EmptyState compact icon={<TagIcon />} title="עוד אין קופונים" description={editable ? 'יוצרים קופון ב"קופון חדש".' : "כשיהיו קופונים, הם יופיעו כאן."} />
        </Card>
      ) : (
        <Card aria-labelledby="coupons-list">
          <CardHeader id="coupons-list" title="הקופונים של העסק" />
          <ul className="divide-y divide-line border-t border-line">
            {coupons.map((coupon) => (
              <li key={`${coupon.id}-${coupon.isActive}`} className="space-y-2 px-4 py-3 sm:px-5">
                <div className="flex flex-wrap items-center gap-2">
                  <span dir="ltr" className="font-semibold">
                    {coupon.code}
                  </span>
                  <bdi className="text-md">{coupon.name}</bdi>
                  <Badge tone={coupon.isActive ? "success" : "neutral"}>{coupon.isActive ? "פעיל" : "כבוי"}</Badge>
                </div>
                <p className="text-sm text-ink-soft">
                  הנחה {couponDiscountText(coupon)} · {validityText(coupon)} · נוצל {formatNumber(coupon.uses)}
                  {coupon.maxUses !== null ? ` מתוך ${formatNumber(coupon.maxUses)}` : ""}
                </p>
                {coupon.note ? (
                  <p className="text-sm break-words text-ink-soft">
                    <bdi>{coupon.note}</bdi>
                  </p>
                ) : null}
                {access.canWrite ? (
                  <div className="flex flex-wrap gap-2">
                    {access.inPlan ? (
                      <CouponButton
                        orgId={orgId}
                        initial={{
                          id: coupon.id,
                          code: coupon.code,
                          name: coupon.name,
                          kind: coupon.discountBp !== null ? "percent" : "amount",
                          value: coupon.discountBp !== null ? formatNumber(coupon.discountBp / 100) : priceInput(coupon.discountAgorot ?? 0),
                          validFrom: coupon.validFrom ?? "",
                          validTo: coupon.validTo ?? "",
                          maxUses: coupon.maxUses === null ? "" : String(coupon.maxUses),
                          isActive: coupon.isActive,
                          note: coupon.note ?? "",
                        }}
                      />
                    ) : null}
                    {coupon.isActive || access.inPlan ? <CouponActiveButton orgId={orgId} id={coupon.id} active={coupon.isActive} /> : null}
                    {coupon.uses === 0 ? <DeleteCouponButton orgId={orgId} id={coupon.id} /> : null}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

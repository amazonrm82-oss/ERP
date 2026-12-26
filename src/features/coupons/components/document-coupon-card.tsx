import { Card, CardBody, CardHeader } from "@/components/ui/card";

import { documentCoupon, getCouponsAccess } from "../queries";
import type { CouponDocumentKind } from "../schema";
import { DocumentCouponForm } from "./document-coupon-form";

/** DSC-03: the coupon on a draft quote or order. Shown to whoever may edit the draft while the plan holds coupons. */
export async function DocumentCouponCard({ orgId, kind, documentId, canEdit }: { orgId: string; kind: CouponDocumentKind; documentId: string; canEdit: boolean }) {
  if (!canEdit) return null;
  const access = await getCouponsAccess(orgId);
  if (!access.inPlan || !access.discounts) return null;
  const current = await documentCoupon(orgId, kind, documentId);
  return (
    <Card aria-labelledby={`coupon-${documentId}`} className="mb-5 print:hidden">
      <CardHeader id={`coupon-${documentId}`} title="קופון" />
      <CardBody>
        <DocumentCouponForm orgId={orgId} kind={kind} documentId={documentId} current={current} />
      </CardBody>
    </Card>
  );
}

import "@/features/print/print.css";

import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/ui/page-header";
import { DeliveryNote } from "@/features/order-deliveries/components/delivery-note";
import { listOrderDeliveries } from "@/features/order-deliveries/queries";
import { getOrderDocumentData } from "@/features/orders/document-server";
import { orderPath } from "@/features/orders/paths";
import { getOrder } from "@/features/orders/queries";
import { PrintButton } from "@/features/print/components/print-button";
import { getOrgContext } from "@/features/shell/queries";
import { isUuid } from "@/lib/paths";

export const metadata: Metadata = { title: "תעודת משלוח" };

type Props = { params: Promise<{ orgId: string; orderId: string; deliveryId: string }> };

/** ORD-07: a delivery's delivery note, for printing or saving as PDF from the browser. Whoever reads the order reads it. */
export default async function DeliveryNotePage({ params }: Props) {
  const { orgId, orderId, deliveryId } = await params;
  if (!isUuid(orderId) || !isUuid(deliveryId)) notFound();
  const context = await getOrgContext(orgId);
  const order = await getOrder(orgId, orderId);
  if (!order) notFound();
  const deliveries = await listOrderDeliveries(orgId, order.id);
  const delivery = deliveries.find((d) => d.id === deliveryId);
  if (!delivery) notFound();
  const data = await getOrderDocumentData(orgId, order, context.org.name);
  return (
    <div className="max-w-4xl space-y-4">
      <div data-print-page="" className="print:hidden">
        <PageHeader
          title="תעודת משלוח"
          back={{ href: orderPath(orgId, order.id), label: order.numberDisplay ? `הזמנה ${order.numberDisplay}` : "הזמנה" }}
          actions={<PrintButton label="הדפסה או שמירה כ-PDF" />}
        />
        {delivery.status === "cancelled" ? <p className="text-sm text-ink-soft">המשלוח בוטל.</p> : null}
      </div>
      <DeliveryNote data={data} delivery={delivery} timeZone={context.org.timeZone} />
    </div>
  );
}

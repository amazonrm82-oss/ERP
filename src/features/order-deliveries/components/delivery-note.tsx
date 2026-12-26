import { BrandScope } from "@/features/branding/components/brand-scope";
import { OrgLogo } from "@/features/branding/components/org-logo";
import type { OrderDocumentData } from "@/features/orders/document-server";
import { formatDate, formatNumber, zoneDate } from "@/lib/format";

import { DELIVERY_STATUS_LABELS, type OrderDelivery } from "../model";

/**
 * ORD-07: a delivery note (תעודת משלוח) in the business's design: the business, the customer and the shipping address, the
 * items and quantities this delivery holds, carrier and tracking, and lines to sign on receipt. No prices.
 */
export function DeliveryNote({ data, delivery, timeZone }: { data: OrderDocumentData; delivery: OrderDelivery; timeZone: string }) {
  const { business, customer, order, lines, design } = data;
  const lineOf = new Map(lines.map((line) => [line.id, line]));
  const day = delivery.shippedAt ?? delivery.deliveredAt;
  return (
    <BrandScope color={data.color}>
      <article aria-label={`תעודת משלוח ${delivery.numberDisplay ?? ""}`} className="space-y-6 rounded-lg border border-line bg-surface p-4 text-ink sm:p-8 print:border-0 print:p-0">
        <header className="flex flex-wrap items-start justify-between gap-4 border-b-2 border-accent pb-4">
          <div className="min-w-0 space-y-1 text-sm">
            {data.logoUrl ? <OrgLogo url={data.logoUrl} alt="" className="mb-2 h-14 max-w-48" /> : null}
            <p className="text-base font-semibold">
              <bdi>{business.name}</bdi>
            </p>
            {design.showBusinessDetails && business.taxId ? (
              <p>
                מספר עוסק: <bdi dir="ltr">{business.taxId}</bdi>
              </p>
            ) : null}
            {design.showBusinessDetails && business.address ? <p>{business.address}</p> : null}
            {design.showBusinessDetails && business.phone ? (
              <p>
                <bdi dir="ltr">{business.phone}</bdi>
              </p>
            ) : null}
          </div>
          <div className="space-y-1 text-end">
            <h2 className="text-xl font-semibold text-accent-strong">תעודת משלוח</h2>
            <p className="text-sm">
              מספר: <bdi dir="ltr">{delivery.numberDisplay ?? delivery.seq}</bdi>
            </p>
            {order.numberDisplay ? (
              <p className="text-sm">
                להזמנה: <bdi dir="ltr">{order.numberDisplay}</bdi>
              </p>
            ) : null}
            {day ? <p className="text-sm">תאריך: {formatDate(zoneDate(new Date(day), timeZone))}</p> : null}
            <p className="text-sm text-ink-soft">מצב: {DELIVERY_STATUS_LABELS[delivery.status]}</p>
          </div>
        </header>

        <section aria-label="נמען" className="grid gap-4 text-sm sm:grid-cols-2">
          <div className="space-y-0.5">
            <p className="text-ink-soft">אל:</p>
            <p className="font-medium">
              <bdi>{customer?.name ?? "—"}</bdi>
            </p>
            {customer?.attention ? (
              <p>
                לידי: <bdi>{customer.attention}</bdi>
              </p>
            ) : null}
          </div>
          {order.shippingAddress ? (
            <div className="space-y-0.5">
              <p className="text-ink-soft">כתובת למשלוח:</p>
              <p className="whitespace-pre-line">{order.shippingAddress}</p>
            </div>
          ) : null}
        </section>

        <table className="w-full border-collapse text-sm">
          <caption className="sr-only">הפריטים במשלוח</caption>
          <thead>
            <tr className="border-b-2 border-line-strong">
              <th scope="col" className="py-2 text-start font-semibold">
                פריט
              </th>
              <th scope="col" className="px-2 py-2 text-end font-semibold">
                כמות
              </th>
            </tr>
          </thead>
          <tbody>
            {delivery.lines.map((line) => {
              const item = lineOf.get(line.orderLineId);
              return (
                <tr key={line.id} className="border-b border-line align-top">
                  <td className="py-2">
                    <p className="font-medium">
                      <bdi>{item?.name ?? "פריט"}</bdi>
                    </p>
                    {item?.description ? <p className="whitespace-pre-line text-ink-soft">{item.description}</p> : null}
                  </td>
                  <td className="px-2 py-2 text-end tabular-nums">
                    {formatNumber(line.quantity)}
                    {item?.unitName ? ` ${item.unitName}` : ""}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        {delivery.carrier || delivery.trackingNumber ? (
          <p className="text-sm">
            {delivery.carrier ? (
              <>
                חברת משלוחים: <bdi>{delivery.carrier}</bdi>
              </>
            ) : null}
            {delivery.carrier && delivery.trackingNumber ? " · " : ""}
            {delivery.trackingNumber ? (
              <>
                מספר מעקב: <bdi dir="ltr">{delivery.trackingNumber}</bdi>
              </>
            ) : null}
          </p>
        ) : null}

        <section aria-label="אישור קבלה" className="grid gap-6 pt-6 text-sm sm:grid-cols-3" data-print-keep="">
          <p className="border-t border-line-strong pt-1 text-ink-soft">שם המקבל</p>
          <p className="border-t border-line-strong pt-1 text-ink-soft">תאריך</p>
          <p className="border-t border-line-strong pt-1 text-ink-soft">חתימה</p>
        </section>
      </article>
    </BrandScope>
  );
}

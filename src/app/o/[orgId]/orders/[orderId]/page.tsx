import { DocumentCouponCard } from "@/features/coupons/components/document-coupon-card";
import type { Metadata } from "next";
import { CustomerHoldWarning } from "@/features/customer-holds/components/customer-hold-warning";
import { ApprovalCard } from "@/features/approvals/components/quote-approval-card";
import Link from "next/link";
import { notFound } from "next/navigation";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { PageHeader } from "@/components/ui/page-header";
import { confirmOrderAction, deleteOrderAction, deleteOrderLineAction, setOrderStatusAction } from "@/features/orders/actions";
import { OrderDetailsForm } from "@/features/orders/components/order-details-form";
import { OrderStatusBadge } from "@/features/orders/components/order-list-items";
import { OrderLineForm } from "@/features/orders/components/order-line-form";
import { OrderStatusControl } from "@/features/orders/components/order-status-control";
import { orderDocumentPath, orderPath, ordersPath } from "@/features/orders/paths";
import { ButtonLink } from "@/components/ui/button";
import { OrderPdfButton } from "@/features/orders/components/order-pdf-button";
import { listOrderPdfFiles, orderPdfOutdated, orderPdfStorable } from "@/features/orders/pdf-server";
import { getOrder, getOrderDecision, getOrderLinkStatus, getOrderMoney, getOrderParties, getOrderPricing, listOrderLines, listOrderSchedule } from "@/features/orders/queries";
import { OrderMoneyCard } from "@/features/orders/components/order-money-card";
import { OrderLinkCard } from "@/features/orders/components/order-link-card";
import { QuoteDecisionCard } from "@/features/quotes/components/quote-decision-card";
import { PaymentScheduleCard } from "@/features/quotes/components/quote-schedule-card";
import { RecordDocumentsCard } from "@/features/documents/components/record-documents-card";
import { RecordPaymentsCard } from "@/features/payments/components/record-payments-card";
import { PaymentLinksCard } from "@/features/payment-links/components/payment-links-card";
import { orderEditing } from "@/features/orders/schema";
import { deliveryContactLabel, orderSourceLabels, shippingAddressHint } from "@/features/orders/texts";
import { getOrgTerms } from "@/features/terminology/queries";
import { quotePath } from "@/features/quotes/paths";
import { priceSourceText } from "@/features/deal-lines/schema";
import { BundleLineControl } from "@/features/products/components/bundle-line-control";
import { RecipientLineControl } from "@/features/punch-cards/components/recipient-line-control";
import { getRecipientSetup } from "@/features/punch-cards/recipient-server";
import { orgHasFeature, orgPdfQuotaZero } from "@/features/settings/queries";
import { canEditRecordHint, getOrgContext } from "@/features/shell/queries";
import { OrderDeliveriesCard } from "@/features/order-deliveries/components/order-deliveries-card";
import { listOrderDeliveries } from "@/features/order-deliveries/queries";
import { must } from "@/lib/db-read";
import { formatDate, formatDateTime, formatMoney } from "@/lib/format";
import { isUuid, paths } from "@/lib/paths";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "הזמנה" };

type Props = { params: Promise<{ orgId: string; orderId: string }> };

const linkClass = "text-accent-strong underline-offset-4 hover:underline";

const BILLING_LABELS: Record<string, string> = { monthly: "חודשי", quarterly: "רבעוני", yearly: "שנתי" };

/**
 * ORD-01 / ORD-02 / ORD-03: one order. Whoever reads its deal (else contact, else company) reads it; whoever may edit that
 * record edits it: lines only while it is a draft, the delivery details until it is cancelled (RLS decides again).
 */
export default async function OrderPage({ params }: Props) {
  const { orgId, orderId } = await params;
  if (!isUuid(orderId)) notFound();
  const context = await getOrgContext(orgId);
  const order = await getOrder(orgId, orderId);
  if (!order) notFound();
  const supabase = await createClient();
  const parentQuery = order.dealId
    ? supabase.from("deals").select("owner_id, deleted_at").eq("organization_id", orgId).eq("id", order.dealId).maybeSingle()
    : order.contactId
      ? supabase.from("contacts").select("owner_id, deleted_at").eq("organization_id", orgId).eq("id", order.contactId).maybeSingle()
      : order.companyId
        ? supabase.from("companies").select("owner_id, deleted_at").eq("organization_id", orgId).eq("id", order.companyId).maybeSingle()
        : null;
  const [lines, parties, parent, schedule, linkStatus, decision, terms, money, hasDocuments, hasPayments, hasDelivery, deliveries] = await Promise.all([
    listOrderLines(orgId, order.id),
    getOrderParties(orgId, order),
    parentQuery,
    listOrderSchedule(orgId, order.id),
    // ORD-05: the customer's link (for who may manage it) and their answer (owners and admins, RLS)
    order.status === "draft" ? Promise.resolve(null) : getOrderLinkStatus(orgId, order.id),
    order.status === "draft" ? Promise.resolve(null) : getOrderDecision(orgId, order.id),
    // RVW-49: the business's own words (FLD-10)
    getOrgTerms(orgId),
    // ORD-02 / ORD-04: billed and paid, overall and per schedule step (a numbered order only; RLS decides what counts)
    order.status === "draft" ? Promise.resolve(null) : getOrderMoney(orgId, [order.id]).then((map) => map.get(order.id) ?? null),
    orgHasFeature(orgId, "documents"),
    orgHasFeature(orgId, "payments"),
    // ORD-07
    orgHasFeature(orgId, "order_delivery"),
    order.status === "draft" ? Promise.resolve([]) : listOrderDeliveries(orgId, order.id),
  ]);
  const parentRow = parent ? must(parent, "order parent") : null;
  const mayEdit = parentRow !== null && parentRow.deleted_at === null && canEditRecordHint(context, parentRow.owner_id);
  const editing = orderEditing(order.status);
  // PKG-06: the service recipient of each punch card line (the choices while the draft is editable)
  const recipients = await getRecipientSetup(orgId, "order", order.id, { contactId: order.contactId, companyId: order.companyId }, lines, mayEdit && editing.lines);
  // a draft's new lines are priced like deal lines (PL-03): the order's day, VAT mode and the customer's price list
  const [pricing, hasProducts, hasDiscounts] =
    mayEdit && editing.lines
      ? await Promise.all([getOrderPricing(orgId, order), orgHasFeature(orgId, "products"), orgHasFeature(orgId, "discounts")])
      : [null, false, false];
  const back = order.dealId
    ? { href: paths.deal(orgId, order.dealId), label: parties.deal ?? terms.deal.singular }
    : order.contactId
      ? { href: paths.contact(orgId, order.contactId), label: parties.contact ?? terms.contact.singular }
      : order.companyId
        ? { href: paths.company(orgId, order.companyId), label: parties.company ?? "חברה" }
        : { href: ordersPath(orgId), label: "הזמנות" };
  const title = order.numberDisplay ? `הזמנה ${order.numberDisplay}` : "הזמנה בטיוטה";
  // ORD-05 PDF: the PDF kept when the order got its number; whoever may edit its record keeps a missing one
  // owner's answer (34) ב: the newest is the one the customer gets; the earlier versions stay for staff
  const pdfFiles = order.status !== "draft" ? await listOrderPdfFiles(supabase, orgId, order.id) : [];
  const pdfFile = pdfFiles[0] ?? null;
  // owner (337) א: a plan whose PDF quota is zero offers no PDF of its own ("זמין מחבילת אישית")
  const pdfZero = order.status !== "draft" ? await orgPdfQuotaZero(orgId) : false;
  const hasOrders = await orgHasFeature(orgId, "orders");

  return (
    <div className="max-w-4xl">
      <PageHeader
        title={title}
        back={back}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {/* ORD-05 part one: the confirmation as the customer sees it, to print or save as PDF */}
            <ButtonLink href={orderDocumentPath(orgId, order.id)} variant="secondary" size="sm">
              תצוגה והדפסה
            </ButtonLink>
            {order.status !== "draft" ? (
              <OrderPdfButton
                orgId={orgId}
                orderId={order.id}
                href={pdfFile ? paths.file(orgId, pdfFile.id) : null}
                canStore={hasOrders && orderPdfStorable(order) && mayEdit}
                outdated={orderPdfOutdated(order, pdfFile)}
                pdfZero={pdfZero}
              />
            ) : null}
            {mayEdit && order.status === "draft" ? (
              <>
                <ConfirmButton
                  variant="primary"
                  size="sm"
                  title="לאשר את ההזמנה?"
                  description="ההזמנה תקבל מספר רץ, והשורות והמחירים שלה יינעלו. מועד האספקה, כתובת המשלוח וההערות נשארים לעריכה. קובץ PDF של ההזמנה נשמר עכשיו, ושינוי של מועד האספקה, כתובת המשלוח או ההערות יוצר ממנו גרסה חדשה. הזמנה שאושרה לא נמחקת, רק מבוטלת."
                  confirmLabel="אישור ההזמנה"
                  action={confirmOrderAction.bind(null, orgId, order.id)}
                >
                  אישור ההזמנה
                </ConfirmButton>
                <ConfirmButton
                  title="למחוק את הטיוטה?"
                  description="הטיוטה והשורות שלה יימחקו. אי אפשר לשחזר אותן."
                  confirmLabel="מחיקת הטיוטה"
                  action={deleteOrderAction.bind(null, orgId, order.id)}
                >
                  מחיקה
                </ConfirmButton>
              </>
            ) : null}
            {mayEdit && editing.status ? (
              <ConfirmButton
                title="לבטל את ההזמנה?"
                description="ההזמנה תסומן כמבוטלת ותישאר ברשימה עם המספר שלה. אי אפשר להחזיר הזמנה מבוטלת."
                confirmLabel="ביטול ההזמנה"
                action={setOrderStatusAction.bind(null, orgId, order.id, "cancelled")}
              >
                ביטול ההזמנה
              </ConfirmButton>
            ) : null}
          </div>
        }
      />
      {/* COL-05: a warning while the order is a draft */}
      {order.status === "draft" ? (
        <div className="mb-4 empty:hidden">
          <CustomerHoldWarning orgId={orgId} customer={{ contactId: order.contactId, companyId: order.companyId }} />
        </div>
      ) : null}
      {/* APR / DSC-02 (owner (572) ב): a draft's discount above the person's ceiling waits for an approval */}
      <div className="mb-4 empty:hidden">
        <ApprovalCard orgId={orgId} type="order" id={order.id} />
      </div>
      <div className="mb-5 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-ink-soft">
        <OrderStatusBadge status={order.status} />
        <span>{orderSourceLabels(terms)[order.source]}</span>
        <span>תאריך {formatDate(order.orderDate)}</span>
        {order.cancelledAt ? <span>בוטלה {formatDate(order.cancelledAt)}</span> : null}
        {order.customerName ? (
          <span>
            לקוח: <bdi className="text-ink">{order.customerName}</bdi>
          </span>
        ) : null}
        {order.customerDeletedAt ? <span>הלקוח נמחק</span> : null}
        {order.quoteId ? (
          <Link href={quotePath(orgId, order.quoteId)} className={linkClass}>
            הצעת מחיר {parties.quote ? <bdi dir="ltr">{parties.quote}</bdi> : null}
          </Link>
        ) : null}
        {order.originalOrderId ? (
          <Link href={orderPath(orgId, order.originalOrderId)} className={linkClass}>
            תוספת להזמנה {parties.original ? <bdi dir="ltr">{parties.original}</bdi> : null}
          </Link>
        ) : null}
      </div>
      {order.status === "draft" ? (
        <p className="mb-5 text-sm text-ink-soft">טיוטה: אפשר להוסיף ולמחוק שורות. באישור ההזמנה היא מקבלת מספר והשורות והמחירים ננעלים.</p>
      ) : order.source === "quote" ? (
        <p className="mb-5 text-sm text-ink-soft">השורות והמחירים הם כפי שהלקוח אישר בהצעה. שינוי מחיר עובר דרך תוספת להצעה.</p>
      ) : null}

      <div className="space-y-5">
        <Card aria-labelledby="order-customer">
          <CardHeader id="order-customer" title="לקוח" />
          <CardBody className="space-y-1 text-sm">
            {order.contactId ? (
              <p>
                {terms.contact.singular}:{" "}
                <Link href={paths.contact(orgId, order.contactId)} className={linkClass}>
                  <bdi>{parties.contact ?? terms.contact.singular}</bdi>
                </Link>
              </p>
            ) : null}
            {order.companyId ? (
              <p>
                חברה:{" "}
                <Link href={paths.company(orgId, order.companyId)} className={linkClass}>
                  <bdi>{parties.company ?? "חברה"}</bdi>
                </Link>
              </p>
            ) : null}
            {order.dealId ? (
              <p>
                {terms.deal.singular}:{" "}
                <Link href={paths.deal(orgId, order.dealId)} className={linkClass}>
                  <bdi>{parties.deal ?? terms.deal.singular}</bdi>
                </Link>
              </p>
            ) : null}
            {!order.contactId && !order.companyId && !order.dealId ? <p className="text-ink-soft">הלקוח של ההזמנה נמחק.</p> : null}
          </CardBody>
        </Card>

        {/* ORD-05: the customer's answer through the link, with its evidence (owners and admins only) */}
        {decision ? <QuoteDecisionCard decision={decision} /> : null}
        {/* ORD-05: the customer's link, for a numbered order that is not cancelled and whose customer was not deleted */}
        {linkStatus && mayEdit && (linkStatus.active || (order.status !== "cancelled" && !order.customerDeletedAt)) ? (
          <OrderLinkCard
            orgId={orgId}
            orderId={order.id}
            active={linkStatus.active}
            createdText={linkStatus.createdAt ? formatDate(linkStatus.createdAt) : ""}
          />
        ) : null}

        {/* ORD-05 PDF (owner's answer (34) ב): the earlier versions of the order's PDF stay for staff; the customer gets the newest */}
        {pdfFiles.length > 1 ? (
          <Card aria-labelledby="order-pdf-versions">
            <CardHeader id="order-pdf-versions" title="גרסאות קודמות של קובץ ה-PDF" />
            <CardBody>
              <ul className="space-y-1 text-sm">
                {pdfFiles.slice(1).map((file) => (
                  <li key={file.id}>
                    <a href={paths.file(orgId, file.id)} className="text-accent-strong underline">
                      {`נוצר ב-${formatDateTime(file.createdAt)}`}
                    </a>
                  </li>
                ))}
              </ul>
            </CardBody>
          </Card>
        ) : null}

        {mayEdit && editing.status ? (
          <Card aria-labelledby="order-status">
            <CardHeader id="order-status" title="מצב" />
            <CardBody>
              <OrderStatusControl orgId={orgId} orderId={order.id} status={order.status} />
            </CardBody>
          </Card>
        ) : null}

        <Card aria-labelledby="order-lines">
          <CardHeader id="order-lines" title="שורות" />
          <CardBody className="space-y-4">
            {lines.length === 0 ? (
              <p className="text-sm text-ink-soft">עוד אין שורות בהזמנה.</p>
            ) : (
              <ul className="divide-y divide-line">
                {lines.map((line) =>
                  line.kind === "group" ? (
                    <li key={line.id} className="py-2 font-medium first:pt-0">
                      <bdi>{line.name}</bdi>
                    </li>
                  ) : (
                    <li key={line.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-2 first:pt-0 last:pb-0">
                      <div className="min-w-0 flex-1">
                        <p className="font-medium break-words">
                          <bdi>{line.name}</bdi>
                        </p>
                        {line.description ? <p className="text-sm break-words text-ink-soft">{line.description}</p> : null}
                        <p className="text-sm text-ink-soft">
                          <span className="tabular-nums">{line.quantity}</span>
                          {line.unitName ? ` ${line.unitName}` : ""} × <span className="tabular-nums">{formatMoney(line.unitPriceAgorot)}</span>
                          {BILLING_LABELS[line.billing] ? ` · ${BILLING_LABELS[line.billing]}` : ""}
                          {line.discountBp ? ` · הנחה ${line.discountBp / 100}%` : line.discountAgorot ? ` · הנחה ${formatMoney(line.discountAgorot)}` : ""}
                          {line.vatExempt ? ' · פטור ממע"מ' : ""}
                          {line.productId ? ` · ${priceSourceText(line.priceSource, line.priceListName)}` : ""}
                        </p>
                        {line.bundleDisplay ? (
                          <BundleLineControl
                            display={line.bundleDisplay}
                            parts={line.bundleParts}
                            lineQuantity={line.quantity}
                            edit={mayEdit && editing.lines ? { orgId, kind: "order", parentId: order.id, lineId: line.id } : null}
                          />
                        ) : null}
                        {recipients.lines[line.id] ? (
                          <RecipientLineControl
                            orgId={orgId}
                            kind="order"
                            docId={order.id}
                            lineId={line.id}
                            recipient={recipients.lines[line.id]}
                            edit={mayEdit && editing.lines ? recipients.edit : null}
                          />
                        ) : null}
                      </div>
                      <span className="flex items-center gap-2">
                        <span className="font-medium whitespace-nowrap tabular-nums">{formatMoney(line.totalAgorot)}</span>
                        {mayEdit && editing.lines ? (
                          <ConfirmButton title="למחוק את השורה?" confirmLabel="מחיקה" action={deleteOrderLineAction.bind(null, orgId, order.id, line.id)}>
                            מחיקה
                          </ConfirmButton>
                        ) : null}
                      </span>
                    </li>
                  ),
                )}
              </ul>
            )}
            <dl className="space-y-1 border-t border-line pt-3 text-sm">
              {order.discountTotalAgorot > 0 ? (
                <div className="flex justify-between gap-4">
                  <dt>הנחה</dt>
                  <dd className="tabular-nums">−{formatMoney(order.discountTotalAgorot)}</dd>
                </div>
              ) : null}
              <div className="flex justify-between gap-4">
                <dt>לפני מע&quot;מ</dt>
                <dd className="tabular-nums">{formatMoney(order.netTotalAgorot)}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt>מע&quot;מ{order.vatRateBp !== null && order.vatRateBp > 0 ? ` (${order.vatRateBp / 100}%)` : ""}</dt>
                <dd className="tabular-nums">{formatMoney(order.vatAgorot)}</dd>
              </div>
              <div className="flex justify-between gap-4 font-medium">
                <dt>סה&quot;כ</dt>
                <dd className="tabular-nums">{formatMoney(order.totalAgorot)}</dd>
              </div>
            </dl>
            {pricing ? (
              <div className="border-t border-line pt-4">
                <h3 className="mb-3 text-md font-semibold">שורה חדשה</h3>
                <OrderLineForm orgId={orgId} orderId={order.id} pricing={pricing} products={hasProducts} discounts={hasDiscounts} />
              </div>
            ) : null}
          </CardBody>
        </Card>

        {/* DSC-03: a coupon code on the draft */}
        <DocumentCouponCard orgId={orgId} kind="order" documentId={order.id} canEdit={mayEdit && order.status === "draft"} />
        {/* ORD-04: the payment schedule (a quote's order carries the accepted quote's, locked); built while a draft */}
        <PaymentScheduleCard orgId={orgId} ownerId={order.id} kind="order" steps={schedule} totalAgorot={order.totalAgorot} canEdit={mayEdit && editing.lines} />
        {money && (hasDocuments || hasPayments) ? <OrderMoneyCard money={money} schedule={schedule} billing={hasDocuments} payments={hasPayments} /> : null}
        {/* ORD-07: deliveries and their delivery notes (a numbered order; shown while the plan holds the key or deliveries exist) */}
        {order.status !== "draft" && (hasDelivery || deliveries.length > 0) ? (
          <OrderDeliveriesCard
            orgId={orgId}
            orderId={order.id}
            items={lines.map((line) => ({ id: line.id, kind: line.kind, name: line.name, quantity: line.quantity, unitName: line.unitName }))}
            deliveries={deliveries}
            canEdit={hasDelivery && mayEdit && order.status !== "cancelled"}
            canCancel={mayEdit}
            timeZone={context.org.timeZone}
          />
        ) : null}
        {/* ORD-06 part two: the order's documents and payments (a numbered order only; each card shows with its plan key) */}
        {order.status !== "draft" ? (
          <>
            <RecordDocumentsCard orgId={orgId} subject={{ kind: "order", id: order.id }} />
            <RecordPaymentsCard orgId={orgId} subject={{ kind: "order", id: order.id }} />
            {/* LNK-02: payment links for the order (hidden without a payment provider) */}
            <PaymentLinksCard
              orgId={orgId}
              source={{ kind: "order", id: order.id }}
              totalAgorot={order.totalAgorot}
              totalOf="ההזמנה"
              schedule={schedule}
              canOpen={order.status !== "cancelled" && !order.customerDeletedAt}
            />
          </>
        ) : null}

        <Card aria-labelledby="order-delivery">
          <CardHeader id="order-delivery" title="אספקה" />
          <CardBody>
            <OrderDetailsForm
              orgId={orgId}
              orderId={order.id}
              values={{
                deliveryDate: order.deliveryDate,
                shippingAddress: order.shippingAddress,
                notes: order.notes,
                deliveryContactId: order.deliveryContactId,
              }}
              deliveryContact={order.deliveryContactId ? { id: order.deliveryContactId, label: parties.deliveryContact ?? terms.contact.singular } : null}
              editable={mayEdit && editing.details}
              texts={{ deliveryContact: deliveryContactLabel(terms), contact: terms.contact.singular, shippingHint: shippingAddressHint(terms) }}
            />
          </CardBody>
        </Card>
      </div>
    </div>
  );
}

// ORD-07: a numbered order's deliveries (a delivery note each), with status, carrier and tracking. The database holds every
// rule (migration order_deliveries): only a numbered order that is not cancelled, never above an order line's quantity,
// lines frozen once the delivery left, shipped/delivered stamped by the server, the https tracking link, plan key
// `order_delivery`.

export const DELIVERY_STATUSES = ["pending", "shipped", "delivered", "returned", "cancelled"] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export const DELIVERY_STATUS_LABELS: Record<DeliveryStatus, string> = {
  pending: "בהכנה",
  shipped: "נשלח",
  delivered: "נמסר",
  returned: "הוחזר",
  cancelled: "בוטל",
};

/** What a delivery may move to (= app.order_deliveries_check): anything from preparation; once it left never back to
 * preparation; a cancelled one never changes. The current status comes first. */
export function nextStatuses(current: DeliveryStatus): DeliveryStatus[] {
  if (current === "cancelled") return ["cancelled"];
  if (current === "pending") return [...DELIVERY_STATUSES];
  return DELIVERY_STATUSES.filter((status) => status !== "pending");
}

export const isDeliveryStatus = (value: unknown): value is DeliveryStatus => typeof value === "string" && (DELIVERY_STATUSES as readonly string[]).includes(value);

export const CARRIER_MAX = 60;
export const TRACKING_NUMBER_MAX = 60;
export const TRACKING_URL_MAX = 300;
/** = the database's check on tracking_number */
export const TRACKING_NUMBER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 ./-]{0,59}$/;

export type DeliveryLine = { id: string; orderLineId: string; quantity: number };

export type OrderDelivery = {
  id: string;
  seq: number;
  numberDisplay: string | null;
  status: DeliveryStatus;
  carrier: string | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  shippedAt: string | null;
  deliveredAt: string | null;
  lines: DeliveryLine[];
};

type OrderItem = { id: string; kind: string; quantity: number };

/** What is left to deliver of each item line: its quantity less what deliveries that are not cancelled hold. */
export function quantitiesLeft(items: readonly OrderItem[], deliveries: readonly OrderDelivery[], except?: string): Map<string, number> {
  const left = new Map<string, number>();
  for (const item of items) if (item.kind === "item") left.set(item.id, item.quantity);
  for (const delivery of deliveries) {
    if (delivery.status === "cancelled" || delivery.id === except) continue;
    for (const line of delivery.lines) {
      const now = left.get(line.orderLineId);
      if (now !== undefined) left.set(line.orderLineId, Math.round((now - line.quantity) * 1000) / 1000);
    }
  }
  return left;
}

/** Every item line delivered in full by deliveries that were delivered (the order may then be marked delivered by staff). */
export function allDelivered(items: readonly OrderItem[], deliveries: readonly OrderDelivery[]): boolean {
  const done = deliveries.filter((d) => d.status === "delivered");
  const left = quantitiesLeft(items, done);
  return items.some((item) => item.kind === "item") && [...left.values()].every((value) => value <= 0);
}

/** A tracking link the page may show: https only (the database's rule is stricter, app.qr_target_url_ok). */
export function shownTrackingUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

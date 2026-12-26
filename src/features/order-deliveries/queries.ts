import "server-only";

import { must } from "@/lib/db-read";
import { readAllPagesByIds } from "@/lib/paged-read";
import { createClient } from "@/lib/supabase/server";

import { isDeliveryStatus, type OrderDelivery } from "./model";

/** ORD-07: an order's deliveries with their lines (RLS: whoever reads the order), in order. */
export async function listOrderDeliveries(orgId: string, orderId: string): Promise<OrderDelivery[]> {
  const supabase = await createClient();
  const rows = must(
    await supabase
      .from("order_deliveries")
      .select("id, seq, number_display, status, carrier, tracking_number, tracking_url, shipped_at, delivered_at")
      .eq("organization_id", orgId)
      .eq("order_id", orderId)
      .order("seq")
      .limit(1000),
    "order deliveries",
  );
  if (rows.length === 0) return [];
  // PostgREST answers at most 1,000 rows a read: paged, by slices of delivery ids (review 4)
  const lines = await readAllPagesByIds(
    rows.map((row) => row.id),
    async (ids, from, to) =>
      must(
        await supabase
          .from("order_delivery_lines")
          .select("id, delivery_id, order_line_id, quantity")
          .eq("organization_id", orgId)
          .in("delivery_id", ids)
          .order("id")
          .range(from, to),
        "order delivery lines",
      ) ?? [],
  );
  return rows.map((row) => ({
    id: row.id,
    seq: row.seq,
    numberDisplay: row.number_display,
    status: isDeliveryStatus(row.status) ? row.status : "pending",
    carrier: row.carrier,
    trackingNumber: row.tracking_number,
    trackingUrl: row.tracking_url,
    shippedAt: row.shipped_at,
    deliveredAt: row.delivered_at,
    lines: lines.filter((line) => line.delivery_id === row.id).map((line) => ({ id: line.id, orderLineId: line.order_line_id, quantity: Number(line.quantity) })),
  }));
}

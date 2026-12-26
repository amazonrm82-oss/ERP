"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { orderPath } from "@/features/orders/paths";
import { actionContext } from "@/lib/action-context";
import { INVALID_ARGS } from "@/lib/action-args";
import { fail, ok, type ActionResult } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";

import { CARRIER_MAX, DELIVERY_STATUSES, TRACKING_NUMBER_PATTERN, TRACKING_URL_MAX } from "./model";
import { deliveryNotePath } from "./paths";

// ORD-07: an order's deliveries, written with the user's session (RLS: whoever may edit the order; the database keeps every
// rule and answers with a hint).

const CANNOT_EDIT = "אי אפשר לשנות את המשלוחים של ההזמנה. ייתכן שהיא בוטלה, שהיא עוד טיוטה, או שאין לכם הרשאה לערוך אותה.";

const text = (max: number) =>
  z
    .string()
    .max(max * 4)
    .transform((value) => value.trim())
    .refine((value) => value.length <= max, { message: "too long" })
    .transform((value) => (value === "" ? null : value));

const tracking = z.object({
  carrier: text(CARRIER_MAX),
  trackingNumber: text(60).refine((value) => value === null || TRACKING_NUMBER_PATTERN.test(value), { message: "tracking" }),
  trackingUrl: text(TRACKING_URL_MAX),
});
const newDelivery = tracking.extend({
  lines: z.array(z.object({ orderLineId: z.guid(), quantity: z.number().positive().max(9999999) })).max(200),
});
const change = tracking.partial().extend({ status: z.enum(DELIVERY_STATUSES).optional() });

const TRACKING_INVALID = "מספר המעקב יכול להכיל אותיות באנגלית, ספרות, רווחים ו-‎- / .‎ בלבד, עד 60 תווים. תקנו אותו ונסו שוב.";

function writeError(error: { code?: string; message?: string; hint?: string }): string {
  if (error.code === "42501") return CANNOT_EDIT;
  return dbErrorMessage(error);
}

function revalidate(orgId: string, orderId: string) {
  revalidatePath(orderPath(orgId, orderId));
}

/** A new delivery (status "בהכנה") with the items it holds. */
export async function addDeliveryAction(orgId: string, orderId: string, input: unknown): Promise<ActionResult<{ id: string }>> {
  const parsed = newDelivery.safeParse(input);
  if (!parsed.success) return fail(parsed.error.issues.some((issue) => issue.message === "tracking") ? TRACKING_INVALID : INVALID_ARGS);
  const context = await actionContext(orgId, orderId);
  if (!context.ok) return context;
  const { supabase } = context;
  const { data, error } = await supabase
    .from("order_deliveries")
    .insert({ organization_id: orgId, order_id: orderId, carrier: parsed.data.carrier, tracking_number: parsed.data.trackingNumber, tracking_url: parsed.data.trackingUrl })
    .select("id")
    .single();
  if (error) return fail(writeError(error));
  if (parsed.data.lines.length > 0) {
    const lines = await supabase
      .from("order_delivery_lines")
      .insert(parsed.data.lines.map((line) => ({ organization_id: orgId, delivery_id: data.id, order_line_id: line.orderLineId, quantity: line.quantity })));
    if (lines.error) {
      // all or nothing for the person: the pending delivery goes again (a pending one may be deleted)
      await supabase.from("order_deliveries").delete().eq("organization_id", orgId).eq("id", data.id);
      return fail(writeError(lines.error));
    }
  }
  revalidate(orgId, orderId);
  return ok({ id: data.id }, "המשלוח נוסף.");
}

/** A delivery's status or tracking. */
export async function updateDeliveryAction(orgId: string, orderId: string, deliveryId: string, input: unknown): Promise<ActionResult> {
  const parsed = change.safeParse(input);
  if (!parsed.success) return fail(parsed.error.issues.some((issue) => issue.message === "tracking") ? TRACKING_INVALID : INVALID_ARGS);
  const context = await actionContext(orgId, orderId, deliveryId);
  if (!context.ok) return context;
  const patch: { status?: string; carrier?: string | null; tracking_number?: string | null; tracking_url?: string | null } = {};
  if (parsed.data.status !== undefined) patch.status = parsed.data.status;
  if (parsed.data.carrier !== undefined) patch.carrier = parsed.data.carrier;
  if (parsed.data.trackingNumber !== undefined) patch.tracking_number = parsed.data.trackingNumber;
  if (parsed.data.trackingUrl !== undefined) patch.tracking_url = parsed.data.trackingUrl;
  const { data, error } = await context.supabase
    .from("order_deliveries")
    .update(patch)
    .eq("organization_id", orgId)
    .eq("order_id", orderId)
    .eq("id", deliveryId)
    .select("id");
  if (error) return fail(writeError(error));
  if (data.length === 0) return fail(CANNOT_EDIT);
  revalidate(orgId, orderId);
  revalidatePath(deliveryNotePath(orgId, orderId, deliveryId));
  return ok(undefined, "המשלוח עודכן.");
}

/** A delivery still in preparation is removed (one that left is cancelled instead). */
export async function deleteDeliveryAction(orgId: string, orderId: string, deliveryId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, orderId, deliveryId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("order_deliveries").delete().eq("organization_id", orgId).eq("order_id", orderId).eq("id", deliveryId).select("id");
  if (error) return fail(writeError(error));
  if (data.length === 0) return fail("אפשר למחוק רק משלוח שעוד בהכנה. משלוח שיצא מבטלים.");
  revalidate(orgId, orderId);
  return ok(undefined, "המשלוח נמחק.");
}

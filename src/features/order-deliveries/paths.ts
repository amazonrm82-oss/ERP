import { orderPath } from "@/features/orders/paths";

/** ORD-07: a delivery's printable delivery note. */
export const deliveryNotePath = (orgId: string, orderId: string, deliveryId: string) => `${orderPath(orgId, orderId)}/deliveries/${deliveryId}`;

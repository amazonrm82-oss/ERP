import { formatMoney, formatNumber } from "@/lib/format";

/** "10%" or "₪50" for a coupon's discount. */
export function couponDiscountText(coupon: { discountBp: number | null; discountAgorot: number | null }): string {
  if (coupon.discountBp !== null) return `${formatNumber(coupon.discountBp / 100)}%`;
  if (coupon.discountAgorot !== null) return formatMoney(coupon.discountAgorot);
  return "";
}

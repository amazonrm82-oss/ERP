import { priceListApplies } from "./status";

/**
 * PL-04: a special price for a customer on one product (public.customer_prices). Pure, so the picker and
 * the server agree.
 *
 * A special price belongs to a contact or a company, carries a fixed unit price typed with its own VAT
 * mode (like a product's price, TAX-04) and optional dates (inclusive, the business's days). It is used
 * only within its dates. A document line whose price box is left empty takes, BEFORE any price list, the
 * first special price that applies of: the document's contact, that contact's company, the document's own
 * company (PL-03's order, pickSpecialPrice()). Since owner (914) א the line stores it as its own source
 * (price_source 'customer_price', customer_price_id naming it), judged by the database like a price list's
 * claim; the approval rules take it as the reference price while it applies (else the catalog price).
 */

export type SpecialPrice = {
  id: string;
  productId: string;
  contactId: string | null;
  companyId: string | null;
  priceAgorot: number;
  priceIncludesVat: boolean;
  validFrom: string | null;
  validTo: string | null;
};

/** True when the special price is used on that day ("YYYY-MM-DD", the business's time zone). */
export function specialPriceApplies(price: Pick<SpecialPrice, "validFrom" | "validTo">, day: string): boolean {
  return priceListApplies({ isActive: true, validFrom: price.validFrom, validTo: price.validTo }, day);
}

/**
 * The special price a line takes: the first candidate that applies on the day, in the order the caller
 * gives (the contact's, the contact's company's, the document's company's); a set price outside its dates
 * is passed over, as an expired price list is (pickCustomerList()). null = none.
 */
export function pickSpecialPrice(candidates: ReadonlyArray<SpecialPrice | null>, day: string): SpecialPrice | null {
  for (const price of candidates) {
    if (price !== null && specialPriceApplies(price, day)) return price;
  }
  return null;
}

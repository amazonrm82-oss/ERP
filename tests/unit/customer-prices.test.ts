import { describe, expect, it } from "vitest";

import { pulledPrice } from "@/features/deal-lines/pricing";
import { priceSourceText } from "@/features/deal-lines/schema";
import { pickSpecialPrice, specialPriceApplies, type SpecialPrice } from "@/features/price-lists/customer-price";
import type { PricedProduct } from "@/features/price-lists/price";

const product: PricedProduct = { id: "p1", priceAgorot: 10000, priceIncludesVat: false, vatKind: "taxable" };
const special = (fields: Partial<SpecialPrice>): SpecialPrice => ({
  id: "s1",
  productId: "p1",
  contactId: "c1",
  companyId: null,
  priceAgorot: 8000,
  priceIncludesVat: false,
  validFrom: null,
  validTo: null,
  ...fields,
});
const list = { id: "l1", name: "מחירון", isActive: true, validFrom: null, validTo: null, lines: [{ id: "t1", productId: "p1", minQuantity: 0, priceAgorot: 9000, discountBp: null, priceIncludesVat: false }] };

describe("PL-04: special customer prices", () => {
  it("applies only within its dates (inclusive)", () => {
    expect(specialPriceApplies(special({ validFrom: "2026-01-01", validTo: "2026-01-31" }), "2026-01-31")).toBe(true);
    expect(specialPriceApplies(special({ validFrom: "2026-01-01" }), "2025-12-31")).toBe(false);
    expect(specialPriceApplies(special({ validTo: "2026-01-01" }), "2026-01-02")).toBe(false);
  });

  it("the first candidate that applies wins; one outside its dates is passed over", () => {
    const expired = special({ id: "a", validTo: "2020-01-01" });
    const company = special({ id: "b", contactId: null, companyId: "co" });
    expect(pickSpecialPrice([expired, company], "2026-06-01")?.id).toBe("b");
    expect(pickSpecialPrice([null, null], "2026-06-01")).toBeNull();
  });

  it("wins over the price list, and is stored as its own source naming the special price (owner (914) א)", () => {
    const pulled = pulledPrice(product, list, 1, "2026-06-01", false, 1800, [special({})]);
    expect(pulled).toEqual({ priceAgorot: 8000, source: "customer_price", priceListId: null, priceListName: null, customerPriceId: special({}).id, special: true });
    expect(priceSourceText("customer_price", null)).toBe("מחיר ללקוח");
    // without one the list applies as before
    expect(pulledPrice(product, list, 1, "2026-06-01", false, 1800)).toMatchObject({ priceAgorot: 9000, source: "price_list", special: false });
  });

  it("is carried into the line's VAT mode at the rate; another product's special price is ignored", () => {
    expect(pulledPrice(product, null, 1, "2026-06-01", true, 1800, [special({})]).priceAgorot).toBe(9440);
    expect(pulledPrice(product, null, 1, "2026-06-01", false, 1800, [special({ priceIncludesVat: true, priceAgorot: 11800 })]).priceAgorot).toBe(10000);
    expect(pulledPrice(product, null, 1, "2026-06-01", false, 1800, [special({ productId: "p2" })])).toMatchObject({ priceAgorot: 10000, special: false });
  });
});

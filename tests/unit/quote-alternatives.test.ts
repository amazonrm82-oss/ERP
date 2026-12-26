import { describe, expect, it } from "vitest";

import { alternativeChoice, alternativeTotals, cleanAlternativeNames, isExtraOptional, lineAlternativeName, quoteAlternatives } from "@/features/quotes/alternatives";
import type { QuoteLine } from "@/features/quotes/queries";

const line = (id: string, price: number, extra: Partial<QuoteLine> = {}): QuoteLine => ({
  id,
  position: 1,
  kind: "item",
  productId: null,
  name: id,
  description: null,
  unitName: null,
  quantity: 1,
  unitPriceAgorot: price,
  discountBp: null,
  discountAgorot: null,
  vatExempt: false,
  billing: "one_time",
  isOptional: false,
  optionalSelected: false,
  source: "manual",
  priceListId: null,
  priceListName: null,
  totalAgorot: price,
  bundleDisplay: null,
  bundleParts: [],
  ...extra,
});

// QUO-21: alternatives are groups of optional lines; one is picked whole
describe("quote alternatives (QUO-21)", () => {
  const lines = [
    line("line-1", 1000),
    line("line-2", 5000, { isOptional: true, alternative: 1, optionalSelected: true }),
    line("line-3", 9000, { isOptional: true, alternative: 2 }),
    line("line-4", 300, { isOptional: true }),
  ];
  const quote = { vatRateBp: 0, pricesIncludeVat: false, discountBp: null, discountAgorot: null };

  it("lists the alternatives that hold lines, names a line's alternative and tells extras apart", () => {
    const alts = quoteAlternatives(["בסיס", "מורחב", "ריק"], lines);
    expect(alts.map((a) => [a.key, a.name, a.lineIds])).toEqual([
      [1, "בסיס", ["line-2"]],
      [2, "מורחב", ["line-3"]],
    ]);
    expect(quoteAlternatives(null, lines)).toEqual([]);
    expect(lineAlternativeName(lines[2], ["בסיס", "מורחב"])).toBe("מורחב");
    expect(lines.filter(isExtraOptional).map((l) => l.id)).toEqual(["line-4"]);
  });

  it("a choice is the picked alternative's lines and the extras; each alternative has its own total", () => {
    const alts = quoteAlternatives(["בסיס", "מורחב"], lines);
    expect(alternativeChoice(alts, 2, ["line-4"])).toEqual(["line-3", "line-4"]);
    const totals = alternativeTotals(quote, lines, alts, ["line-4"]);
    expect(totals.get(1)).toBe(6300);
    expect(totals.get(2)).toBe(10300);
  });

  it("names: 2..3, trimmed, distinct, at most 60 characters", () => {
    expect(cleanAlternativeNames([" א ", "ב", ""])).toEqual(["א", "ב"]);
    expect(cleanAlternativeNames(["א"])).toBeNull();
    // review 6: the length counts code points, as char_length in the database (an emoji is one, not two)
    expect(cleanAlternativeNames(["😀".repeat(60), "ב"])).toEqual(["😀".repeat(60), "ב"]);
    expect(cleanAlternativeNames(["😀".repeat(61), "ב"])).toBeNull();
    expect(cleanAlternativeNames(["א", "א"])).toBeNull();
    expect(cleanAlternativeNames(["א", "ב", "ג", "ד"])).toBeNull();
    expect(cleanAlternativeNames(["א", "x".repeat(61)])).toBeNull();
  });
});

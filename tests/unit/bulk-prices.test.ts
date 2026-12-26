import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { bulkPrice, parseBulkPercent, type BulkRounding } from "@/features/price-lists/bulk";

const fixture = JSON.parse(readFileSync(join(process.cwd(), "tests/unit/fixtures/bulk-prices.json"), "utf8")) as Array<{
  old: number;
  bp: number;
  rounding: BulkRounding;
  new: number;
}>;

describe("PL-05: the bulk price rule (= app.price_bulk_new)", () => {
  it("matches the shared fixture", () => {
    for (const row of fixture) expect(bulkPrice(row.old, row.bp, row.rounding), JSON.stringify(row)).toBe(row.new);
  });
  it("refuses bad input", () => {
    expect(bulkPrice(-1, 100, "agora")).toBeNull();
    expect(bulkPrice(1.5, 100, "agora")).toBeNull();
    expect(bulkPrice(100, 100, "x" as BulkRounding)).toBeNull();
  });
  it("reads a percent within -50..100, not 0", () => {
    expect(parseBulkPercent("5")).toBe(500);
    expect(parseBulkPercent("-2.5%")).toBe(-250);
    expect(parseBulkPercent("+100")).toBe(10000);
    expect(parseBulkPercent("0")).toBeNull();
    expect(parseBulkPercent("-60")).toBeNull();
    expect(parseBulkPercent("101")).toBeNull();
    expect(parseBulkPercent("abc")).toBeNull();
  });
});

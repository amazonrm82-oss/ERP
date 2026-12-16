import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { daysBefore, keysByUse, parseProductUsage, PRODUCT_USAGE_KEYS, PRODUCT_USAGE_LABELS } from "@/features/platform/product-usage";

// OPS-11: the closed list of capabilities in TS equals app.product_usage_keys() of the latest migration that defines it,
// and every key has a branch in app.product_usage_count_day.
function latestMigrationWith(marker: string): string {
  const dir = join(process.cwd(), "supabase", "migrations");
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  let found = "";
  for (const f of files) {
    const text = readFileSync(join(dir, f), "utf8");
    if (text.includes(marker)) found = text;
  }
  return found;
}

describe("OPS-11 product usage keys", () => {
  const sql = latestMigrationWith("create or replace function app.product_usage_keys()");

  it("TS keys equal the SQL list, in order", () => {
    const body = sql.slice(sql.indexOf("create or replace function app.product_usage_keys()"));
    const list = body.slice(body.indexOf("array["), body.indexOf("]::text[]"));
    const keys = [...list.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(keys).toEqual([...PRODUCT_USAGE_KEYS]);
  });

  it("every key has a count branch and a Hebrew label", () => {
    const count = latestMigrationWith("create or replace function app.product_usage_count_day(");
    for (const key of PRODUCT_USAGE_KEYS) {
      expect(count, key).toContain(`('${key}', (select count(*)`);
      expect(PRODUCT_USAGE_LABELS[key].length, key).toBeGreaterThan(0);
    }
  });
});

describe("OPS-11 parse", () => {
  it("reads the answer, drops unknown keys and malformed rows", () => {
    const u = parseProductUsage({
      from: "2026-12-01",
      to: "2026-12-15",
      grain: "week",
      org: null,
      counted_through: "2026-12-15",
      waiting: 2,
      series: [
        { period: "2026-11-29", key: "leads_created", count: 4, businesses: 2 },
        { period: "2026-11-29", key: "made_up", count: 9, businesses: 9 },
        { period: "bad", key: "leads_created", count: 1, businesses: 1 },
      ],
      totals: { leads_created: { count: 4, businesses: 2 }, nope: { count: 1, businesses: 1 } },
      businesses: [{ id: "a", total: 4, counts: { leads_created: 4, nope: 3 } }, { total: 1 }],
      business_total: 1,
      next_offset: null,
    });
    expect(u?.grain).toBe("week");
    expect(u?.periods).toEqual(["2026-11-29"]);
    expect(u?.series["2026-11-29"]).toEqual({ leads_created: { count: 4, businesses: 2 } });
    expect(u?.totals).toEqual({ leads_created: { count: 4, businesses: 2 } });
    expect(u?.businesses).toEqual([{ id: "a", total: 4, counts: { leads_created: 4 } }]);
    expect(parseProductUsage(null)).toBeNull();
    expect(parseProductUsage({ from: "x", to: "2026-12-01" })).toBeNull();
  });

  it("orders keys by businesses, then count, then list order", () => {
    const order = keysByUse({ quotes_created: { count: 1, businesses: 3 }, leads_created: { count: 50, businesses: 3 }, exports: { count: 9, businesses: 1 } });
    expect(order.slice(0, 3)).toEqual(["leads_created", "quotes_created", "exports"]);
    expect(order.length).toBe(PRODUCT_USAGE_KEYS.length);
  });

  it("counts days back across months", () => {
    expect(daysBefore("2026-12-01", 1)).toBe("2026-11-30");
    expect(daysBefore("2026-03-01", 29)).toBe("2026-01-31");
  });
});

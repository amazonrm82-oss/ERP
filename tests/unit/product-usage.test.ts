import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  daysBefore,
  keysByUse,
  parseProductUsage,
  PRODUCT_USAGE_BY_BUSINESS_RANGES,
  PRODUCT_USAGE_FIRST_DAY,
  PRODUCT_USAGE_KEYS,
  PRODUCT_USAGE_LABELS,
} from "@/features/platform/product-usage";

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

describe("OPS-11 ranges and floor (delta review)", () => {
  const read = latestMigrationWith("create or replace function public.platform_product_usage(");
  const snap = latestMigrationWith("create table if not exists app.product_usage_org_ranges");
  it("the screen's per-business ranges equal the snapshot's, and the first day equals the read's floor", () => {
    const list = `(${PRODUCT_USAGE_BY_BUSINESS_RANGES.join(", ")})`;
    expect(snap).toContain(`check (range_days in ${list})`);
    expect(read).toContain(`v_range in ${list}`);
    expect(read).toContain(`p_from < date '${PRODUCT_USAGE_FIRST_DAY}'`);
  });
});

describe("OPS-11 count rules (review of dd40ccc9)", () => {
  const count = latestMigrationWith("create or replace function app.product_usage_count_day(");
  it("counts real use only", () => {
    expect(count).toContain("m.series_index = 1");
    expect(count).toContain("not (a.metadata ? 'kind')");
    expect(count).toContain("d.imported_at is null");
    expect(count).toContain("r.status <> 'skipped'");
    expect(count).toContain("g.outcome = 'ok'");
    expect(count.match(/m\.status <> 'failed'/g)?.length).toBe(3);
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
      first_day: "2026-11-01",
      by_business: true,
      series: [
        { period: "2026-11-29", key: "leads_created", count: 4, peak_businesses: 2 },
        { period: "2026-11-29", key: "made_up", count: 9, peak_businesses: 9 },
        { period: "bad", key: "leads_created", count: 1, peak_businesses: 1 },
      ],
      totals: {
        leads_created: { count: 4, peak_businesses: 2, businesses: 3 },
        exports: { count: 1, peak_businesses: 1 },
        nope: { count: 1, peak_businesses: 1, businesses: 1 },
      },
      businesses: [{ id: "a", total: 4, counts: { leads_created: 4, nope: 3 } }, { total: 1 }],
      business_total: 1,
      next_offset: null,
    });
    expect(u?.grain).toBe("week");
    expect(u?.periods).toEqual(["2026-11-29"]);
    expect(u?.series["2026-11-29"]).toEqual({ leads_created: { count: 4, peak: 2, businesses: null } });
    // distinct businesses only where the answer carried them
    expect(u?.totals).toEqual({ leads_created: { count: 4, peak: 2, businesses: 3 }, exports: { count: 1, peak: 1, businesses: null } });
    expect(u?.firstDay).toBe("2026-11-01");
    expect(u?.byBusiness).toBe(true);
    expect(u?.snapshotComplete).toBe(false);
    expect(parseProductUsage({ from: "2026-12-01", to: "2026-12-01", snapshot_complete: true })?.snapshotComplete).toBe(true);
    expect(parseProductUsage({ from: "2026-12-01", to: "2026-12-01" })?.byBusiness).toBe(false);
    expect(u?.businesses).toEqual([{ id: "a", total: 4, counts: { leads_created: 4 } }]);
    expect(parseProductUsage(null)).toBeNull();
    expect(parseProductUsage({ from: "x", to: "2026-12-01" })).toBeNull();
  });

  it("orders keys by businesses (else the daily peak), then count, then list order", () => {
    const order = keysByUse({
      quotes_created: { count: 1, peak: 1, businesses: 3 },
      leads_created: { count: 50, peak: 2, businesses: 3 },
      exports: { count: 9, peak: 1, businesses: 1 },
      deals_created: { count: 2, peak: 2, businesses: null },
    });
    expect(order.slice(0, 4)).toEqual(["leads_created", "quotes_created", "deals_created", "exports"]);
    expect(order.length).toBe(PRODUCT_USAGE_KEYS.length);
  });

  it("counts days back across months", () => {
    expect(daysBefore("2026-12-01", 1)).toBe("2026-11-30");
    expect(daysBefore("2026-03-01", 29)).toBe("2026-01-31");
  });
});

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { mapLimited, OVERVIEW_MAX_BUSINESSES, overviewBusinesses, overviewOffered } from "@/features/multi-business/model";

// CHN-06: the overview covers the businesses the person owns and may open, each read on its own with the person's session.

const m = (id: string, role: string) => ({ id, name: id, role });

describe("CHN-06 businesses overview", () => {
  it("offers the screen only to an owner of two or more open businesses", () => {
    expect(overviewOffered([m("a", "owner"), m("b", "admin")], [])).toBe(false);
    expect(overviewOffered([m("a", "owner"), m("b", "owner")], [])).toBe(true);
    expect(overviewOffered([m("a", "owner"), m("b", "owner")], ["b"])).toBe(false);
  });

  it("covers only owned, open businesses, at most 20", () => {
    const many = Array.from({ length: 30 }, (_, i) => m(`o${i}`, "owner"));
    expect(overviewBusinesses([...many, m("x", "member")], ["o0"]).map((b) => b.id)).toEqual(many.slice(1, 1 + OVERVIEW_MAX_BUSINESSES).map((b) => b.id));
  });

  it("runs at most 4 businesses at a time and keeps their order", async () => {
    let running = 0;
    let most = 0;
    const out = await mapLimited(Array.from({ length: 11 }, (_, i) => i), 4, async (i) => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((r) => setTimeout(r, 2));
      running -= 1;
      return i * 2;
    });
    expect(most).toBe(4);
    expect(out).toEqual(Array.from({ length: 11 }, (_, i) => i * 2));
    expect(await mapLimited([], 4, async (x) => x)).toEqual([]);
  });

  it("reads each business with the person's own client and one business per query, never a service key or a cross-business function", () => {
    const source = readFileSync(join(process.cwd(), "src/features/multi-business/queries.ts"), "utf8");
    expect(source).toMatch(/from "@\/lib\/supabase\/server"/);
    expect(source).not.toMatch(/supabase\/service/);
    expect(source.match(/\.eq\("organization_id", orgId\)/g)?.length).toBeGreaterThanOrEqual(1);
    expect(source).toMatch(/report_money_waiting", \{ p_org: orgId/);
    const page = readFileSync(join(process.cwd(), "src/app/app/overview/page.tsx"), "utf8");
    // nothing adds amounts across businesses
    expect(page).not.toMatch(/reduce\(/);
  });
});

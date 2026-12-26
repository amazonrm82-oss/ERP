import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { OVERVIEW_MAX_BUSINESSES, overviewBusinesses, overviewOffered } from "@/features/multi-business/model";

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

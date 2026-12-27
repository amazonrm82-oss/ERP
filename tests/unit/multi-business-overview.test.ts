import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { mapLimited, OVERVIEW_MAX_BUSINESSES, overviewBusinesses, overviewOffered, overviewParts } from "@/features/multi-business/model";

// CHN-06, owner (951) ב: the overview covers every business the person is a member of and may open, each read on its own
// with the person's session and only as their role there reads it.

const m = (id: string, role: string) => ({ id, name: id, role });

describe("CHN-06 businesses overview", () => {
  it("offers the screen to anyone who may open two or more businesses, whatever the role there", () => {
    expect(overviewOffered([m("a", "owner")], [])).toBe(false);
    expect(overviewOffered([m("a", "owner"), m("b", "admin")], [])).toBe(true);
    expect(overviewOffered([m("a", "viewer"), m("b", "member")], [])).toBe(true);
    expect(overviewOffered([m("a", "owner"), m("b", "owner")], ["b"])).toBe(false);
  });

  it("covers every open business the person is a member of, at most 20", () => {
    const many = Array.from({ length: 30 }, (_, i) => m(`o${i}`, i % 2 ? "member" : "owner"));
    expect(overviewBusinesses(many, ["o0"]).map((b) => b.id)).toEqual(many.slice(1, 1 + OVERVIEW_MAX_BUSINESSES).map((b) => b.id));
  });

  it("reads each part only as the role reads it: no task part for a viewer, a member's own money waiting", () => {
    expect(overviewParts("owner")).toEqual({ tasks: true, moneyOwner: "all" });
    expect(overviewParts("admin")).toEqual({ tasks: true, moneyOwner: "all" });
    expect(overviewParts("manager")).toEqual({ tasks: true, moneyOwner: "all" });
    expect(overviewParts("member")).toEqual({ tasks: true, moneyOwner: "me" });
    expect(overviewParts("viewer")).toEqual({ tasks: false, moneyOwner: "all" });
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
    expect(source).toMatch(/overviewParts\(role\)/);
    const page = readFileSync(join(process.cwd(), "src/app/app/overview/page.tsx"), "utf8");
    // nothing adds amounts across businesses
    expect(page).not.toMatch(/reduce\(/);
  });
});

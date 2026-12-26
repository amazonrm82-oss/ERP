import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { groupNet, groupSizeText, groupTree, parseGroupBalance } from "@/features/balances/group";

const full = {
  allowed: true,
  partial: false,
  today: "2026-12-26",
  companies_count: 3,
  open_debt: "15800",
  open_documents: 4,
  overdue_debt: 10800,
  overdue_documents: 3,
  credit: 700,
  aging: { current: 5000, d1_30: 300, d31_60: 10000, d61_90: 0, d91_plus: 500 },
  companies: [
    { id: "r", name: "קבוצה", parent_id: null, open_debt: 10000, overdue_debt: 10000, credit: 0 },
    { id: "s", name: "בת", parent_id: "b", open_debt: 800, overdue_debt: 800, credit: 0 },
    { id: "b", name: "סניף", parent_id: "r", open_debt: 5000, overdue_debt: 0, credit: 700 },
  ],
};

describe("BAL-05: the combined balance of a company group", () => {
  it("reads every answer of public.company_group_balance and refuses any other shape", () => {
    expect(parseGroupBalance({ allowed: false })).toEqual({ allowed: false });
    expect(parseGroupBalance({ allowed: false, feature: false })).toEqual({ allowed: false, feature: false });
    expect(parseGroupBalance({ allowed: true, partial: true, companies: [{ id: "r", name: "x", parent_id: null }] })).toMatchObject({ partial: true });
    expect(parseGroupBalance({ allowed: true, partial: false, too_many: true, companies_count: 250 })).toMatchObject({ too_many: true });
    // the number is left out for a person who does not read every company of the group (review item 3)
    expect(parseGroupBalance({ allowed: true, partial: false, too_many: true })).toEqual({ allowed: true, partial: false, too_many: true });
    const parsed = parseGroupBalance(full);
    expect("today" in parsed && parsed.open_debt).toBe(15800);
    for (const bad of [null, {}, { allowed: true }, { ...full, open_debt: -1 }, { ...full, aging: {} }, { allowed: true, partial: true }]) {
      expect(() => parseGroupBalance(bad), JSON.stringify(bad)).toThrow();
    }
  });

  it("orders the companies as a tree with depth, the root first", () => {
    expect(groupTree(full.companies).map((r) => [r.id, r.depth])).toEqual([["r", 0], ["b", 1], ["s", 2]]);
    // a company whose parent is hidden (or the root, whatever its parent) stays at the top level
    expect(groupTree([{ id: "x", parent_id: "gone" }, { id: "y", parent_id: "missing" }]).map((r) => r.depth)).toEqual([0, 0]);
    expect(groupTree([{ id: "x", parent_id: "y" }, { id: "y", parent_id: "x" }]).map((r) => r.id)).toEqual(["x", "y"]);
  });

  it("words the net and the group's size", () => {
    expect(groupNet({ open_debt: 1000, credit: 300 })).toBe(700);
    expect(groupNet({ open_debt: 100, credit: 300 })).toBe(-200);
    expect(groupSizeText(1)).toBe("החברה בלבד");
    expect(groupSizeText(2)).toBe("החברה ועוד חברה אחת שתחתיה");
    expect(groupSizeText(4)).toBe("החברה ועוד 3 חברות שתחתיה");
  });

  it("the plan key is off in every plan and kept out of the landing page's list", () => {
    const dir = join(process.cwd(), "supabase/migrations");
    const sql = readFileSync(join(dir, readdirSync(dir).find((f) => f.endsWith("_group_balance.sql")) as string), "utf8");
    expect(sql).toContain('"group_balance": false');
    expect(sql).not.toMatch(/function public\.plans_public/i);
    expect(sql).toMatch(/set jit = off/);
    expect(sql).toMatch(/language plpgsql stable security invoker/);
  });
});

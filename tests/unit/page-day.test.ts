import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { jerusalemDay, pageDayDue, pageDayKey } from "@/features/account/page-day";

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

describe("owner (1043) ב: the day marker of the first page load", () => {
  it("days are Jerusalem days", () => {
    // 22:30 UTC on 31 December is already 1 January in Israel (UTC+2)
    expect(jerusalemDay(new Date("2026-12-31T22:30:00Z"))).toBe("2027-01-01");
    expect(jerusalemDay(new Date("2026-12-31T21:30:00Z"))).toBe("2026-12-31");
    // summer time (UTC+3)
    expect(jerusalemDay(new Date("2026-07-01T21:30:00Z"))).toBe("2026-07-02");
  });

  it("asks once a day per person", () => {
    expect(pageDayDue(null, "2026-12-28")).toBe(true);
    expect(pageDayDue("2026-12-27", "2026-12-28")).toBe(true);
    expect(pageDayDue("2026-12-28", "2026-12-28")).toBe(false);
    expect(pageDayKey("a")).not.toBe(pageDayKey("b"));
  });

  it("the business frame renders it outside a support session only, and the action never throws", () => {
    const layout = read("src/app/o/[orgId]/layout.tsx");
    expect(layout).toContain("{context.supportUntil ? null : <RecordPageDay orgId={org.id} userId={user.id} />}");
    const action = read("src/features/account/page-day-actions.ts");
    expect(action).toContain('rpc("record_page_day", { p_org: orgId })');
    expect(action).toContain("} catch {");
    expect(action).not.toMatch(/console\./);
    const component = read("src/features/account/components/record-page-day.tsx");
    expect(component).toContain("useEffect");
    expect(component).toContain(".catch(() => undefined)");
  });
});

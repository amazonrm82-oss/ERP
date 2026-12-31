import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { matchingAutoTemplate, WON_PROJECT_EXISTS, WON_PROJECT_FAILED, WON_PROJECT_LABEL, WON_PROJECT_OWNER_ONLY, WON_PROJECT_REFUSALS, wonProjectAnswer, wonProjectDefault, wonProjectHint, type AutoTemplate } from "@/features/deals/won-project";

// DEAL-04 (owner 1112 א): "פתיחת פרויקט" in the close window. Ticked only when a template opens a project by itself
// (app.deals_project_auto's rule), and a ticked box never makes a second project.
describe("close window: open a project (DEAL-04)", () => {
  const t = (id: string, over: Partial<AutoTemplate> = {}): AutoTemplate => ({
    id,
    name: `תבנית ${id}`,
    isActive: true,
    autoOnWon: true,
    autoPipelineId: null,
    createdAt: "2026-12-01T00:00:00Z",
    ...over,
  });

  it("the label is the owner's exact text", () => {
    expect(WON_PROJECT_LABEL).toBe("פתיחת פרויקט");
  });

  it("matches the trigger's template: active, automatic, the deal's pipeline first, then the oldest", () => {
    expect(matchingAutoTemplate([], "p1")).toBeNull();
    expect(matchingAutoTemplate([t("a", { isActive: false }), t("b", { autoOnWon: false })], "p1")).toBeNull();
    expect(matchingAutoTemplate([t("a", { autoPipelineId: "p2" })], "p1")).toBeNull();
    expect(matchingAutoTemplate([t("a", { autoPipelineId: "p2" })], null)).toBeNull();
    const general = t("g", { createdAt: "2026-01-01T00:00:00Z" });
    const own = t("o", { autoPipelineId: "p1", createdAt: "2026-06-01T00:00:00Z" });
    expect(matchingAutoTemplate([general, own], "p1")?.id).toBe("o");
    expect(matchingAutoTemplate([general, own], "p3")?.id).toBe("g");
    expect(matchingAutoTemplate([t("b", { createdAt: "2026-02-01T00:00:00Z" }), t("a", { createdAt: "2026-03-01T00:00:00Z" })], "p1")?.id).toBe("b");
    // the same time: by id
    expect(matchingAutoTemplate([t("b"), t("a")], "p1")?.id).toBe("a");
  });

  it("starts ticked only with a matching template, and says so", () => {
    expect(wonProjectDefault("קליטה")).toBe(true);
    expect(wonProjectDefault(null)).toBe(false);
    expect(wonProjectHint("קליטה")).toContain('"קליטה"');
    // the project opens by the template even when the box is not ticked
    expect(wonProjectHint("קליטה")).toBe('התבנית "קליטה" תפתח פרויקט לעסקה הזו גם בלי הסימון.');
    expect(wonProjectHint(null)).not.toContain("תבנית");
  });

  it("reads the database's answer: created, exists (a template's own project says nothing), anything else a refusal", () => {
    expect(wonProjectAnswer("created", false)).toEqual({ note: null, opened: true });
    expect(wonProjectAnswer("exists", true)).toEqual({ note: null, opened: false });
    expect(wonProjectAnswer("owner_only", true)).toEqual({ note: WON_PROJECT_OWNER_ONLY, opened: false });
    expect(wonProjectAnswer("exists", false)).toEqual({ note: WON_PROJECT_EXISTS, opened: false });
    expect(wonProjectAnswer("refused", false)).toEqual({ note: WON_PROJECT_FAILED, opened: false });
    expect(wonProjectAnswer(null, true)).toEqual({ note: WON_PROJECT_FAILED, opened: false });
  });

  it("every refusal code the database answers has its own line (follow-up of DEAL-04 / AUT-02)", () => {
    const dir = join(process.cwd(), "supabase", "migrations");
    const file = readdirSync(dir)
      .filter((f) => f.endsWith(".sql"))
      .sort()
      .filter((f) => readFileSync(join(dir, f), "utf8").includes("create or replace function public.project_create_for_won_deal"))
      .pop()!;
    const sql = readFileSync(join(dir, file), "utf8");
    const body = sql.slice(sql.indexOf("create or replace function public.project_create_for_won_deal"));
    const fn = body.slice(0, body.indexOf("$$;"));
    const codes = new Set([...fn.matchAll(/(?:return|then) '([a-z_]+)'/g)].map((m) => m[1]));
    for (const ok of ["created", "exists", "refused"]) expect(codes.has(ok), ok).toBe(true);
    codes.delete("created");
    codes.delete("exists");
    codes.delete("refused");
    expect([...codes].sort()).toEqual(Object.keys(WON_PROJECT_REFUSALS).sort());
    for (const code of codes) {
      const answer = wonProjectAnswer(code, true);
      expect(answer.opened).toBe(false);
      expect(answer.note).toBe(WON_PROJECT_REFUSALS[code]);
      expect(answer.note).not.toBe(WON_PROJECT_FAILED);
      expect(answer.note!.startsWith("העסקה נסגרה, אבל הפרויקט לא נפתח")).toBe(true);
    }
    expect(wonProjectAnswer("toString", false)).toEqual({ note: WON_PROJECT_FAILED, opened: false });
  });
});

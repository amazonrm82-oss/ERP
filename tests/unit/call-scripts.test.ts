import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { DEFAULT_CALL_SCRIPTS, scriptsForStage, type CallScript } from "@/features/call-scripts/defaults";

const migration = () => {
  const dir = join(process.cwd(), "supabase/migrations");
  const file = readdirSync(dir).find((name) => name.endsWith("_call_scripts.sql"));
  return readFileSync(join(dir, file as string), "utf8");
};

describe("call scripts (PLB-02)", () => {
  it("the defaults equal app.seed_call_scripts", () => {
    const sql = migration();
    const seeded = [...sql.matchAll(/\('(script|objection)', '((?:[^']|'')*)',\s*E'((?:[^']|'')*)', \d+\)/g)].map((m) => ({
      kind: m[1],
      title: m[2].replace(/''/g, "'"),
      body: m[3].replace(/''/g, "'").replace(/\\n/g, "\n"),
    }));
    expect(seeded).toEqual(DEFAULT_CALL_SCRIPTS);
  });

  it("shows a stage's active scripts and those of every stage, scripts first", () => {
    const s = (id: string, stageId: string | null, kind: "script" | "objection", isActive = true, position = 0): CallScript => ({ id, stageId, kind, title: id, body: "x", position, isActive });
    const list = [s("o-all", null, "objection"), s("s-a", "a", "script"), s("s-b", "b", "script"), s("off", "a", "script", false), s("s-all", null, "script", true, 1)];
    expect(scriptsForStage(list, "a").map((x) => x.id)).toEqual(["s-a", "s-all", "o-all"]);
  });
});

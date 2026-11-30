import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  parentChoices,
  subTeamsText,
  TEAM_MAX_DEPTH,
  teamDescendants,
  teamFilterIds,
  teamFilterLabel,
  visibleTeamOptions,
  teamGoalHint,
  teamPathLabel,
  teamPathOptions,
  teamTree,
  treeIndent,
  type TeamNode,
} from "@/features/settings/team-tree";

// PRM-05: the teams screen's tree, the parent-team picker and the labels in filters and pickers.
const t = (id: string, name: string, parentId: string | null = null): TeamNode => ({ id, name, parentId });

const north = t("n", "צפון");
const haifa = t("h", "חיפה", "n");
const akko = t("a", "עכו", "n");
const haifaBay = t("hb", "מפרץ", "h");
const south = t("s", "דרום");
const teams = [haifaBay, south, akko, north, haifa];

describe("teamTree", () => {
  it("puts each top team first, then its sub-teams by name, depth first", () => {
    const tree = teamTree(teams);
    expect(tree.map((e) => e.team.id)).toEqual(["s", "n", "h", "hb", "a"]);
    expect(tree.map((e) => e.depth)).toEqual([0, 0, 1, 2, 1]);
    expect(tree.find((e) => e.team.id === "hb")?.ancestors).toEqual(["צפון", "חיפה"]);
    expect(tree.find((e) => e.team.id === "n")?.descendantCount).toBe(3);
    expect(tree.find((e) => e.team.id === "h")?.descendantCount).toBe(1);
    expect(tree.find((e) => e.team.id === "s")?.descendantCount).toBe(0);
  });

  it("treats a team whose parent is missing as a top team", () => {
    const tree = teamTree([t("x", "יתום", "gone"), t("y", "רגיל")]);
    expect(tree.map((e) => [e.team.id, e.depth])).toEqual([
      ["x", 0],
      ["y", 0],
    ]);
  });

  it("shows every team once even when stray data holds a loop", () => {
    const tree = teamTree([t("a", "א", "b"), t("b", "ב", "a"), t("c", "ג", "c")]);
    expect(tree.map((e) => e.team.id).sort()).toEqual(["a", "b", "c"]);
    expect(new Set(tree.map((e) => e.team.id)).size).toBe(3);
  });
});

describe("teamDescendants", () => {
  it("finds every team below, not the team itself", () => {
    expect([...teamDescendants("n", teams)].sort()).toEqual(["a", "h", "hb"]);
    expect(teamDescendants("hb", teams).size).toBe(0);
  });

  it("stops on a loop", () => {
    expect([...teamDescendants("a", [t("a", "א", "b"), t("b", "ב", "a")])]).toEqual(["b"]);
  });
});

describe("parentChoices", () => {
  it("never offers the team itself or a team below it", () => {
    const ids = parentChoices("n", teams).map((team) => team.id);
    expect(ids).toEqual(["s"]);
    expect(parentChoices("h", teams).map((team) => team.id)).toEqual(["s", "n", "a"]);
  });

  it("offers a new team every team that leaves room for one more level", () => {
    const chain = Array.from({ length: TEAM_MAX_DEPTH }, (_, i) => t(`c${i}`, `רמה ${i + 1}`, i === 0 ? null : `c${i - 1}`));
    const ids = parentChoices(null, chain).map((team) => team.id);
    // the fifth level is full: nothing may go under it
    expect(ids).toEqual(["c0", "c1", "c2", "c3"]);
  });

  it("counts the levels of the team's own subtree", () => {
    const top = [t("t1", "עליון 1"), t("t2", "עליון 2", "t1"), t("t3", "עליון 3", "t2")];
    const sub = [t("s1", "תת 1"), t("s2", "תת 2", "s1"), t("s3", "תת 3", "s2")];
    // s1 brings 3 levels: under t2 (level 2) = 5, under t3 (level 3) = 6
    const ids = parentChoices("s1", [...top, ...sub]).map((team) => team.id);
    expect(ids).toContain("t1");
    expect(ids).toContain("t2");
    expect(ids).not.toContain("t3");
  });

  it("always offers the current parent, so saving unchanged never fails", () => {
    const deep = Array.from({ length: TEAM_MAX_DEPTH + 1 }, (_, i) => t(`d${i}`, `עמוק ${i + 1}`, i === 0 ? null : `d${i - 1}`));
    expect(parentChoices("d5", deep).map((team) => team.id)).toContain("d4");
  });
});

describe("labels", () => {
  it("joins the names from the top", () => {
    expect(teamPathLabel("hb", teams)).toBe("צפון › חיפה › מפרץ");
    expect(teamPathLabel("s", teams)).toBe("דרום");
    expect(teamPathLabel("missing", teams)).toBe("");
    expect(teamPathOptions(teams).map((o) => o.label)).toEqual(["דרום", "צפון", "צפון › חיפה", "צפון › חיפה › מפרץ", "צפון › עכו"]);
  });

  it("says whether a team's goal counts the teams below it", () => {
    expect(teamGoalHint({ ancestors: [], descendantCount: 0 })).toBe("צוות");
    expect(teamGoalHint({ ancestors: [], descendantCount: 2 })).toBe("צוות, כולל תתי-צוותים");
    expect(teamGoalHint({ ancestors: ["צפון"], descendantCount: 0 })).toBe("תת-צוות של צפון");
    expect(teamGoalHint({ ancestors: ["צפון", "חיפה"], descendantCount: 1 })).toBe("תת-צוות של חיפה, כולל תתי-צוותים");
  });

  it("counts sub-teams in Hebrew and indents from the start side only", () => {
    expect(subTeamsText(1)).toBe("תת-צוות אחד");
    expect(subTeamsText(3)).toBe("3 תתי-צוותים");
    expect(treeIndent(0)).toBe("");
    for (let depth = 1; depth < TEAM_MAX_DEPTH + 2; depth++) {
      expect(treeIndent(depth)).toMatch(/^ms-\d+ border-s-2 border-line ps-3$/);
    }
  });
});

// owner's answers 549 ב and 550 ב: a team filter matches the teams below the team picked
describe("team filters", () => {
  it("expand the team picked to its whole subtree, the team first", () => {
    expect(teamFilterIds("n", teams)).toEqual(["n", "a", "h", "hb"]);
    expect(teamFilterIds("h", teams)).toEqual(["h", "hb"]);
    expect(teamFilterIds("s", teams)).toEqual(["s"]);
  });

  it("an id that is no team of the business matches only itself", () => {
    expect(teamFilterIds("other", teams)).toEqual(["other"]);
  });

  it("stop on a loop in stray data", () => {
    expect(teamFilterIds("x", [t("x", "א", "y"), t("y", "ב", "x")])).toEqual(["x", "y"]);
  });

  it("label a team with the path above it and say when it holds sub-teams", () => {
    expect(teamFilterLabel({ name: "צפון", ancestors: [], descendantCount: 3 })).toBe("צפון (כולל תתי-צוותים)");
    expect(teamFilterLabel({ name: "מפרץ", ancestors: ["צפון", "חיפה"], descendantCount: 0 })).toBe("צפון › חיפה › מפרץ");
  });

  it("offer only the teams shown, in tree order, with paths from the whole tree", () => {
    // a manager of חיפה sees חיפה and מפרץ only; the labels still name צפון above them
    expect(visibleTeamOptions([haifaBay, haifa], teams)).toEqual([
      { id: "h", label: "צפון › חיפה (כולל תתי-צוותים)" },
      { id: "hb", label: "צפון › חיפה › מפרץ" },
    ]);
    expect(visibleTeamOptions([], teams)).toEqual([]);
  });
});

describe("the depth limit matches the database", () => {
  it("TEAM_MAX_DEPTH = v_max of app.teams_parent_tree", () => {
    const dir = join(process.cwd(), "supabase/migrations");
    const file = readdirSync(dir).find((name) => name.endsWith("_team_hierarchy.sql"));
    expect(file).toBeDefined();
    const sql = readFileSync(join(dir, file!), "utf8");
    expect(sql).toMatch(new RegExp(`v_max\\s+constant int := ${TEAM_MAX_DEPTH};`));
  });
});

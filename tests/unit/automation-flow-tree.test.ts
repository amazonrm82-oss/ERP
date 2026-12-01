import { describe, expect, it } from "vitest";

import { fromDbRule } from "@/features/automations/convert";
import { flowProblem } from "@/features/automations/flow";
import {
  addBranchSection,
  canAdd,
  canAddSection,
  draftFlowKind,
  flattenFlow,
  flowCounts,
  innerSteps,
  insertNode,
  listAt,
  allLists,
  blockDepth,
  moveNodeTo,
  moveTargets,
  moveBranchSection,
  moveNode,
  parseFlow,
  removeBranchSection,
  removeNode,
  setOtherwise,
  stepNumbers,
  storedFlowKind,
  type FlowNode,
} from "@/features/automations/flow-tree";

import flowFixture from "./fixtures/automation-flows.json";

type Step = Record<string, unknown>;
const cases = flowFixture as Array<{ name: string; problem: string | null; actions: unknown }>;
const COND = [{ field: "email", op: "not_empty" }];
const note = (body: string): Step => ({ type: "create_note", body });

describe("AUT-13: the flat list <-> the visual tree", () => {
  it("every list the parser accepts becomes a tree and comes back unchanged", () => {
    const accepted = cases.filter((c) => c.problem === null);
    expect(accepted.length).toBeGreaterThan(5);
    for (const c of accepted) {
      const steps = c.actions as Step[];
      const tree = parseFlow(steps, storedFlowKind);
      expect(tree, c.name).not.toBeNull();
      expect(flattenFlow(tree!), c.name).toEqual(steps);
    }
  });

  it("a list whose blocks do not close is no tree; any other list round-trips", () => {
    for (const c of cases) {
      if (!Array.isArray(c.actions)) continue;
      const tree = parseFlow(c.actions as Step[], storedFlowKind);
      if (c.problem === "shape" || c.problem === "wait_shape") expect(tree, c.name).toBeNull();
      else expect(flattenFlow(tree!), c.name).toEqual(c.actions);
    }
  });

  it("reads the blocks as cards: an until-wait with its otherwise, a branch with sections", () => {
    const steps: Step[] = [
      note("a"),
      { type: "wait", amount: 2, unit: "days", conditions: COND },
      { type: "wait_else" },
      note("b"),
      { type: "wait_end" },
      { type: "branch_if", conditions: COND },
      note("c"),
      { type: "branch_elif", conditions: COND },
      { type: "branch_else" },
      { type: "wait", amount: 1, unit: "hours" },
      { type: "branch_end" },
    ];
    const tree = parseFlow(steps, storedFlowKind)!;
    expect(tree.map((n) => n.kind)).toEqual(["step", "until", "branch"]);
    const until = tree[1] as Extract<FlowNode<Step>, { kind: "until" }>;
    expect(until.otherwise?.steps).toEqual([{ kind: "step", step: note("b") }]);
    const branch = tree[2] as Extract<FlowNode<Step>, { kind: "branch" }>;
    expect(branch.sections.map((s) => s.steps.length)).toEqual([1, 0]);
    expect(branch.otherwise?.steps[0]).toEqual({ kind: "step", step: { type: "wait", amount: 1, unit: "hours" } });
    // an until-wait with no "otherwise" keeps none, an empty one keeps its marker
    expect((parseFlow([{ type: "wait", amount: 1, unit: "days", conditions: COND }, { type: "wait_end" }], storedFlowKind)![0] as { otherwise: unknown }).otherwise).toBeNull();
    expect(stepNumbers(steps.map(storedFlowKind))).toEqual([1, 2, 0, 3, 0, 4, 5, 0, 0, 6, 0]);
  });

  it("the builder's drafts (wait_until) and the stored steps give the same tree shape", () => {
    const drafts = [{ type: "wait_until", amount: "1", unit: "days", conditions: "[]" }, { type: "wait_else" }, { type: "create_note", body: "x" }, { type: "wait_end" }];
    const tree = parseFlow(drafts, draftFlowKind)!;
    expect(tree[0].kind).toBe("until");
    expect(flattenFlow(tree)).toEqual(drafts);
    expect(draftFlowKind({ type: "wait" })).toBe("wait");
    expect(storedFlowKind({ type: "wait", amount: 1, unit: "days" })).toBe("wait");
  });

  it("a saved rule opened in the builder becomes a tree and comes back unchanged", () => {
    const actions: Step[] = [
      { type: "branch_if", conditions: [{ field: "email", op: "not_empty" }] },
      { type: "create_note", body: "יש אימייל" },
      { type: "branch_else" },
      { type: "wait", amount: 3, unit: "days", conditions: [{ field: "phone", op: "not_empty" }] },
      { type: "wait_else" },
      { type: "create_note", body: "אין" },
      { type: "wait_end" },
      { type: "branch_end" },
    ];
    expect(flowProblem(actions)).toBeNull();
    const initial = fromDbRule({ name: "x", entity: "lead", triggerType: "created", triggerConfig: {}, conditions: [], actions });
    expect(initial).not.toBeNull();
    const tree = parseFlow(initial!.actions, draftFlowKind);
    expect(tree?.map((n) => n.kind)).toEqual(["branch"]);
    expect(flattenFlow(tree!)).toEqual(initial!.actions);
  });
});

describe("AUT-13: editing the tree", () => {
  const steps: Step[] = [
    note("1"),
    { type: "branch_if", conditions: COND },
    note("2"),
    { type: "branch_elif", conditions: COND },
    note("3"),
    { type: "branch_end" },
    note("4"),
  ];
  const tree = () => parseFlow(steps, storedFlowKind)!;
  const flat = (nodes: FlowNode<Step>[]) => flattenFlow(nodes);
  const valid = (nodes: FlowNode<Step>[]) => expect(flowProblem(flat(nodes))).toBeNull();

  it("adds a step inside a branch section and at the root", () => {
    let t = insertNode(tree(), [{ node: 1, part: 0 }], 1, { kind: "step", step: note("2b") });
    t = insertNode(t, [], 0, { kind: "step", step: note("0") });
    valid(t);
    expect(flat(t).map((s) => s.body ?? s.type)).toEqual(["0", "1", "branch_if", "2", "2b", "branch_elif", "3", "branch_end", "4"]);
    expect(listAt(t, [{ node: 2, part: 1 }])).toHaveLength(1);
  });

  it("moves a block whole among its siblings, and never past the ends", () => {
    const t = moveNode(tree(), [], 1, 1);
    valid(t);
    expect(flat(t).map((s) => s.body ?? s.type)).toEqual(["1", "4", "branch_if", "2", "branch_elif", "3", "branch_end"]);
    expect(moveNode(tree(), [], 0, -1)).toEqual(tree());
  });

  it("removes a block with what is inside it", () => {
    const t = removeNode(tree(), [], 1);
    expect(flat(t)).toEqual([note("1"), note("4")]);
    expect(innerSteps(tree()[1])).toBe(2);
  });

  it("adds, moves and removes sections; the first stays an if", () => {
    const retype = (m: Step, first: boolean) => ({ ...m, type: first ? "branch_if" : "branch_elif" });
    let t = addBranchSection(tree(), [], 1, { type: "branch_elif", conditions: COND });
    valid(t);
    t = moveBranchSection(t, [], 1, 1, -1, retype);
    valid(t);
    expect(flat(t).map((s) => s.body ?? s.type)).toEqual(["1", "branch_if", "3", "branch_elif", "2", "branch_elif", "branch_end", "4"]);
    t = removeBranchSection(t, [], 1, 0, (m) => ({ ...m, type: "branch_if" }));
    valid(t);
    expect(flat(t).map((s) => s.body ?? s.type)).toEqual(["1", "branch_if", "2", "branch_elif", "branch_end", "4"]);
    // the last section cannot go: the branch itself is removed instead
    const one = removeBranchSection(t, [], 1, 0, (m) => m);
    const again = removeBranchSection(one, [], 1, 0, (m) => m);
    expect(again).toEqual(one);
  });

  it("adds and removes an otherwise section", () => {
    let t = setOtherwise(tree(), [], 1, { type: "branch_else" });
    t = insertNode(t, [{ node: 1, part: "otherwise" }], 0, { kind: "step", step: note("else") });
    valid(t);
    expect(flat(t).slice(5, 8).map((s) => s.body ?? s.type)).toEqual(["branch_else", "else", "branch_end"]);
    t = setOtherwise(t, [], 1, null);
    expect(flat(t)).toEqual(steps);
  });

  it("a path that leads nowhere changes nothing", () => {
    expect(insertNode(tree(), [{ node: 0, part: 0 }], 0, { kind: "step", step: note("x") })).toEqual(tree());
    expect(listAt(tree(), [{ node: 9, part: 0 }])).toEqual([]);
  });
});

describe("AUT-13: what may be added (= flowProblem's limits)", () => {
  it("counts and judges the limits", () => {
    expect(flowCounts(["work", "until", "wait_end", "wait"])).toEqual({ total: 4, work: 1, waits: 2, blocks: true });
    const plain = Array<"work">(10).fill("work");
    expect(canAdd(plain, "work", 0)).toBe(false); // 10 without waits and branches
    expect(canAdd(plain, "wait", 0)).toBe(true);
    expect(canAdd(["work"], "branch", 1)).toBe(true); // a block inside a block
    expect(canAdd(["work"], "branch", 2)).toBe(false);
    expect(canAdd(["work"], "until", 2)).toBe(false);
    expect(canAdd(["work"], "wait", 2)).toBe(true);
    expect(canAdd([...Array<"wait">(10).fill("wait")], "until", 0)).toBe(false);
    expect(canAdd([...Array<"work">(20).fill("work"), "wait"], "work", 0)).toBe(false);
    expect(canAddSection(["branch_if", "branch_end"], 1)).toBe(true);
    expect(canAddSection([], 5)).toBe(false);
  });

  it("every list built only through the editing steps the builder offers passes the parser", () => {
    // a small random walk: insert steps, waits, until-waits and branches where canAdd allows, then check
    // mulberry32: a small deterministic generator
    let seed = 7;
    const rand = (n: number) => {
      seed = (seed + 0x6d2b79f5) | 0;
      let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
      return (((x ^ (x >>> 14)) >>> 0) % n);
    };
    for (let round = 0; round < 200; round += 1) {
      let t: FlowNode<Step>[] = [];
      for (let k = 0; k < 15; k += 1) {
        // pick a list: the root or a section of a root block
        const paths: Array<Array<{ node: number; part: number | "otherwise" }>> = [[]];
        t.forEach((n, i) => {
          if (n.kind === "branch") n.sections.forEach((_, p) => paths.push([{ node: i, part: p }]));
          if (n.kind !== "step" && n.otherwise) paths.push([{ node: i, part: "otherwise" }]);
        });
        const path = paths[rand(paths.length)];
        const kinds = flattenFlow(t).map(storedFlowKind);
        const kind = (["work", "wait", "until", "branch"] as const)[rand(4)];
        if (!canAdd(kinds, kind, path.length)) continue;
        const at = rand(listAt(t, path).length + 1);
        const node: FlowNode<Step> =
          kind === "work"
            ? { kind: "step", step: note(String(k)) }
            : kind === "wait"
              ? { kind: "step", step: { type: "wait", amount: 1, unit: "days" } }
              : kind === "until"
                ? { kind: "until", step: { type: "wait", amount: 1, unit: "days", conditions: COND }, otherwise: rand(2) ? { marker: { type: "wait_else" }, steps: [] } : null, end: { type: "wait_end" } }
                : { kind: "branch", sections: [{ marker: { type: "branch_if", conditions: COND }, steps: [] }], otherwise: rand(2) ? { marker: { type: "branch_else" }, steps: [] } : null, end: { type: "branch_end" } };
        t = insertNode(t, path, at, node);
      }
      const out = flattenFlow(t);
      if (out.length === 0) continue;
      expect(flowProblem(out)).toBeNull();
      expect(flattenFlow(parseFlow(out, storedFlowKind)!)).toEqual(out);
    }
  });
});

describe("AUT-13: the visual builder renders the tree as cards", () => {
  it("draws a branch with its sections, an until-wait with its otherwise, and add buttons that name their place", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { FlowEditor } = await import("@/features/automations/components/flow-editor");
    const { draftOf } = await import("@/features/automations/builder-drafts");
    const drafts = ([
      { type: "create_note", body: "a" },
      { type: "wait_until", amount: "3", unit: "days", conditions: "[]" },
      { type: "wait_else" },
      { type: "create_note", body: "b" },
      { type: "wait_end" },
      { type: "branch_if", conditions: "[]" },
      { type: "branch_else" },
      { type: "branch_end" },
    ] as Array<Record<string, string>>).map(draftOf);
    const html = renderToStaticMarkup(
      createElement(FlowEditor, {
        drafts,
        onChange: () => {},
        actionOptions: ["create_note", "create_task"],
        offered: () => true,
        flows: true,
        manual: false,
        renderFields: (d: Record<string, string>, i: number, n: number) => createElement("span", { "data-field": `${d.type}:${i}:${n}` }),
      }),
    );
    // the cards and sections a person sees, with their numbers
    for (const text of ["צעד 1 · הוספת הערה", "צעד 2 · המתנה עד שתנאי מתקיים", "אם התנאי לא התקיים עד הסוף", "צעד 3 · הוספת הערה", "צעד 4 · פיצול", "ענף 1: אם", "אחרת"]) {
      expect(html, text).toContain(text);
    }
    // the fields of each step and of the branch's condition, by their place in the flat list
    expect(html).toContain('data-field="wait_until:1:2"');
    expect(html).toContain('data-field="branch_if:5:4"');
    expect(html).not.toContain("wait_end:");
    // the add buttons are labelled by their place
    expect(html).toContain('aria-label="הוספת צעד אחרי צעד 4"');
    expect(html).toContain('aria-label="הוספת צעד בענף 1 של צעד 4"');
  });

  it("offers no wait to a button rule and no wait or branch without the plan key", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { FlowEditor } = await import("@/features/automations/components/flow-editor");
    const { draftOf } = await import("@/features/automations/builder-drafts");
    const html = renderToStaticMarkup(
      createElement(FlowEditor, {
        drafts: [draftOf({ type: "create_note", body: "a" })],
        onChange: () => {},
        actionOptions: ["create_note"],
        offered: () => true,
        flows: false,
        manual: false,
        renderFields: () => null,
      }),
    );
    expect(html).not.toContain(">המתנה<");
  });
});

describe("AUT-13 (owner (599) ב): moving a card into or out of a section", () => {
  const steps: Step[] = [
    note("1"),
    { type: "branch_if", conditions: COND },
    note("2"),
    { type: "wait", amount: 1, unit: "days", conditions: COND },
    { type: "wait_else" },
    note("3"),
    { type: "wait_end" },
    { type: "branch_else" },
    { type: "branch_end" },
    note("4"),
  ];
  const tree = () => parseFlow(steps, storedFlowKind)!;
  const bodies = (nodes: FlowNode<Step>[]) => flattenFlow(nodes).map((s) => s.body ?? s.type);

  it("lists every section, and offers a step every list but its own", () => {
    expect(allLists(tree()).length).toBe(4); // root, branch "if", its "otherwise", the until-wait's "otherwise"
    expect(moveTargets(tree(), [], 0)).toHaveLength(3);
    expect(moveTargets(tree(), [{ node: 1, part: 0 }, { node: 1, part: "otherwise" }], 0)).toHaveLength(3);
  });

  it("moves a step into a nested section and back out to the main list", () => {
    let t = moveNodeTo(tree(), [], 0, [{ node: 1, part: 0 }, { node: 1, part: "otherwise" }]);
    expect(flowProblem(flattenFlow(t))).toBeNull();
    expect(bodies(t)).toEqual(["branch_if", "2", "wait", "wait_else", "3", "1", "wait_end", "branch_else", "branch_end", "4"]);
    t = moveNodeTo(t, [{ node: 0, part: 0 }, { node: 1, part: "otherwise" }], 0, []);
    expect(bodies(t)).toEqual(["branch_if", "2", "wait", "wait_else", "1", "wait_end", "branch_else", "branch_end", "4", "3"]);
  });

  it("a later sibling's section is found after the card leaves the list", () => {
    const t = moveNodeTo(tree(), [], 0, [{ node: 1, part: "otherwise" }]);
    expect(bodies(t).slice(-4)).toEqual(["branch_else", "1", "branch_end", "4"]);
  });

  it("a block never moves into itself, nor deeper than a block inside a block", () => {
    // the branch holds an until-wait: depth 2, so it may stay only in the main list
    expect(blockDepth(tree()[1])).toBe(2);
    expect(moveTargets(tree(), [], 1)).toEqual([]);
    // the until-wait (depth 1) may go to the main list or the branch's other section, never into its own "otherwise"
    const targets = moveTargets(tree(), [{ node: 1, part: 0 }], 1);
    expect(targets).toEqual([[], [{ node: 1, part: "otherwise" }]]);
    // a target the menu does not offer changes nothing
    expect(moveNodeTo(tree(), [], 1, [{ node: 1, part: 0 }])).toEqual(tree());
  });

  it("every target the menu offers keeps a shape the parser accepts (random walk)", () => {
    // mulberry32: a small deterministic generator
    let seed = 11;
    const rand = (n: number) => {
      seed = (seed + 0x6d2b79f5) | 0;
      let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
      return (((x ^ (x >>> 14)) >>> 0) % n);
    };
    let checked = 0;
    for (let round = 0; round < 150; round += 1) {
      let t: FlowNode<Step>[] = [];
      for (let k = 0; k < 25; k += 1) {
        const lists = allLists(t);
        if (rand(3) === 0 && flattenFlow(t).length > 0) {
          // move: a random card to every target offered, keep one
          const path = lists[rand(lists.length)];
          const list = listAt(t, path);
          if (list.length === 0) continue;
          const at = rand(list.length);
          const before = flattenFlow(t).length;
          for (const target of moveTargets(t, path, at)) {
            const moved = flattenFlow(moveNodeTo(t, path, at, target));
            expect(flowProblem(moved)).toBeNull();
            expect(moved.length).toBe(before);
            checked += 1;
          }
          const targets = moveTargets(t, path, at);
          if (targets.length) t = moveNodeTo(t, path, at, targets[rand(targets.length)]);
          continue;
        }
        const path = lists[rand(lists.length)];
        const kinds = flattenFlow(t).map(storedFlowKind);
        const kind = (["work", "wait", "until", "branch"] as const)[rand(4)];
        if (!canAdd(kinds, kind, path.length)) continue;
        const node: FlowNode<Step> =
          kind === "work"
            ? { kind: "step", step: note(String(k)) }
            : kind === "wait"
              ? { kind: "step", step: { type: "wait", amount: 1, unit: "days" } }
              : kind === "until"
                ? { kind: "until", step: { type: "wait", amount: 1, unit: "days", conditions: COND }, otherwise: { marker: { type: "wait_else" }, steps: [] }, end: { type: "wait_end" } }
                : { kind: "branch", sections: [{ marker: { type: "branch_if", conditions: COND }, steps: [] }], otherwise: { marker: { type: "branch_else" }, steps: [] }, end: { type: "branch_end" } };
        t = insertNode(t, path, rand(listAt(t, path).length + 1), node);
      }
      if (flattenFlow(t).length) expect(flowProblem(flattenFlow(t))).toBeNull();
    }
    expect(checked).toBeGreaterThan(100);
  });
});

describe("AUT-13 (owner (601) ב): the saved rule's cards, read only", () => {
  it("draws the steps, sections and texts without any field or button", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { FlowView } = await import("@/features/automations/components/flow-view");
    const steps = [
      { type: "add_tag", tag_id: "x" },
      { type: "branch_if", conditions: COND },
      { type: "create_note", body: "b" },
      { type: "branch_else" },
      { type: "branch_end" },
      { type: "wait", amount: 2, unit: "days", conditions: COND },
      { type: "wait_end" },
    ];
    const texts = ["הוספת תגית: VIP", "פיצול: אם: יש אימייל", "הוספת הערה: b", "אחרת", "סוף הפיצול", "המתנה עד שתנאי מתקיים: יש טלפון (עד 2 ימים)", "סוף ההמתנה"];
    const html = renderToStaticMarkup(createElement(FlowView, { steps, texts }));
    for (const text of ["צעד 1", "הוספת תגית: VIP", "צעד 2 · פיצול", "ענף 1: אם", "פיצול: אם: יש אימייל", "צעד 3", "אחרת", "אין צעדים בענף הזה.", "צעד 4 · המתנה עד שתנאי מתקיים", "סוף"]) {
      expect(html, text).toContain(text);
    }
    expect(html).not.toMatch(/<(button|select|input|textarea)\b/);
    // markers are never shown as steps of their own
    expect(html).not.toContain("סוף הפיצול");
    expect(html).not.toContain("סוף ההמתנה");
  });

  it("the builder's cards carry no aria-label a field search by label would also find", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { FlowEditor } = await import("@/features/automations/components/flow-editor");
    const { draftOf } = await import("@/features/automations/builder-drafts");
    const drafts = ([{ type: "add_tag", tag_id: "" }, { type: "branch_if", conditions: "[]" }, { type: "branch_else" }, { type: "branch_end" }] as Array<Record<string, string>>).map(draftOf);
    const html = renderToStaticMarkup(
      createElement(FlowEditor, {
        drafts,
        onChange: () => {},
        actionOptions: ["add_tag", "create_note"],
        offered: () => true,
        flows: true,
        manual: false,
        renderFields: () => null,
      }),
    );
    const labels = [...html.matchAll(/aria-label="([^"]*)"/g)].map((m) => m[1]);
    // the browser flow's labels (tests/e2e/main-flow.mjs): the first type select, and no other label holding its words
    expect(labels).toContain("סוג פעולה 1");
    for (const word of ["תגית", "תנאי 1", "מה קורה", "ערך לתנאי"]) {
      expect(labels.filter((label) => label.includes(word)), word).toEqual([]);
    }
    expect(html).toContain("העברה אל…");
  });
});

// AUT-13: the visual builder's model of an automation's steps. The stored steps stay one flat list with marker steps
// (flow.ts, = app.automation_flow_parse); the builder shows them as a tree of cards:
//   a step        a work step or a fixed wait
//   an until-wait {wait with conditions} [wait_else …] wait_end, its "otherwise" section between wait_else and wait_end
//   a branch      branch_if … (branch_elif …)* (branch_else …)? branch_end, one section per condition
// The tree keeps every marker step itself, so flattenFlow(parseFlow(x)) is x for every list the parser accepts (the unit
// test runs it on the shared fixture). The model is generic in the step: the stored shape ({type: wait, conditions}) and
// the builder's drafts ({type: wait_until}) only differ in how a step's kind is read.

import { MAX_BRANCH_SECTIONS, MAX_FLOW_DEPTH, MAX_FLOW_STEPS, MAX_PLAIN_STEPS, MAX_WAITS, MAX_WORK_STEPS } from "./flow";

export type FlowKind = "work" | "wait" | "until" | "wait_else" | "wait_end" | "branch_if" | "branch_elif" | "branch_else" | "branch_end";

export type FlowSection<T> = { marker: T; steps: FlowNode<T>[] };
export type FlowNode<T> =
  | { kind: "step"; step: T }
  | { kind: "until"; step: T; otherwise: FlowSection<T> | null; end: T }
  | { kind: "branch"; sections: FlowSection<T>[]; otherwise: FlowSection<T> | null; end: T };

/** The kind of a stored step: a wait with a conditions key is an until-wait (as flowProblem()). */
export function storedFlowKind(step: unknown): FlowKind {
  if (!step || typeof step !== "object" || Array.isArray(step)) return "work";
  const type = (step as Record<string, unknown>).type;
  if (type === "wait") return "conditions" in step ? "until" : "wait";
  return markerKind(type) ?? "work";
}

/** The kind of a builder draft: the builder calls an until-wait "wait_until". */
export function draftFlowKind(step: { type?: unknown }): FlowKind {
  if (step.type === "wait_until") return "until";
  if (step.type === "wait") return "wait";
  return markerKind(step.type) ?? "work";
}

function markerKind(type: unknown): FlowKind | null {
  switch (type) {
    case "wait_else":
    case "wait_end":
    case "branch_if":
    case "branch_elif":
    case "branch_else":
    case "branch_end":
      return type;
    default:
      return null;
  }
}

/**
 * The tree of a flat list of steps, or null when its blocks do not close properly (a marker out of place, a block left
 * open). Limits (counts, depth, conditions, wait lengths) are flowProblem()'s judgement, not this one's.
 */
export function parseFlow<T>(steps: ReadonlyArray<T>, kindOf: (step: T) => FlowKind): FlowNode<T>[] | null {
  let i = 0;
  // reads nodes until a marker that closes or splits the enclosing block (left for the caller)
  function readList(): FlowNode<T>[] | null {
    const list: FlowNode<T>[] = [];
    while (i < steps.length) {
      const step = steps[i];
      const kind = kindOf(step);
      if (kind === "work" || kind === "wait") {
        list.push({ kind: "step", step });
        i += 1;
      } else if (kind === "until") {
        i += 1;
        let otherwise: FlowSection<T> | null = null;
        if (i < steps.length && kindOf(steps[i]) === "wait_else") {
          const marker = steps[i];
          i += 1;
          const inner = readList();
          if (!inner) return null;
          otherwise = { marker, steps: inner };
        }
        if (i >= steps.length || kindOf(steps[i]) !== "wait_end") return null;
        list.push({ kind: "until", step, otherwise, end: steps[i] });
        i += 1;
      } else if (kind === "branch_if") {
        const sections: FlowSection<T>[] = [];
        let otherwise: FlowSection<T> | null = null;
        let marker = step;
        i += 1;
        for (;;) {
          const inner = readList();
          if (!inner) return null;
          if (otherwise) otherwise.steps = inner;
          else sections.push({ marker, steps: inner });
          if (i >= steps.length) return null;
          const next = kindOf(steps[i]);
          if (next === "branch_end") break;
          if (otherwise) return null;
          if (next === "branch_elif") marker = steps[i];
          else if (next === "branch_else") otherwise = { marker: steps[i], steps: [] };
          else return null;
          i += 1;
        }
        list.push({ kind: "branch", sections, otherwise, end: steps[i] });
        i += 1;
      } else {
        // wait_else, wait_end, branch_elif, branch_else, branch_end: the enclosing block's business
        return list;
      }
    }
    return list;
  }
  const nodes = readList();
  return nodes && i === steps.length ? nodes : null;
}

/** The flat list of a tree (the inverse of parseFlow). */
export function flattenFlow<T>(nodes: ReadonlyArray<FlowNode<T>>): T[] {
  const out: T[] = [];
  for (const node of nodes) {
    if (node.kind === "step") out.push(node.step);
    else if (node.kind === "until") {
      out.push(node.step);
      if (node.otherwise) out.push(node.otherwise.marker, ...flattenFlow(node.otherwise.steps));
      out.push(node.end);
    } else {
      for (const section of node.sections) out.push(section.marker, ...flattenFlow(section.steps));
      if (node.otherwise) out.push(node.otherwise.marker, ...flattenFlow(node.otherwise.steps));
      out.push(node.end);
    }
  }
  return out;
}

/** Where a list of nodes sits: the root, or a section of a block (a branch's section number, or its "otherwise"). */
export type FlowPath = ReadonlyArray<{ node: number; part: number | "otherwise" }>;

function sectionOf<T>(node: FlowNode<T>, part: number | "otherwise"): FlowSection<T> | null {
  if (node.kind === "step") return null;
  if (part === "otherwise") return node.otherwise;
  return node.kind === "branch" ? (node.sections[part] ?? null) : null;
}

/** The list at a path (empty when the path leads nowhere). */
export function listAt<T>(nodes: ReadonlyArray<FlowNode<T>>, path: FlowPath): ReadonlyArray<FlowNode<T>> {
  let list = nodes;
  for (const seg of path) {
    const node = list[seg.node];
    const section = node ? sectionOf(node, seg.part) : null;
    if (!section) return [];
    list = section.steps;
  }
  return list;
}

/** A new tree with the list at a path replaced by fn(list); the tree is returned unchanged when the path leads nowhere. */
export function updateList<T>(nodes: ReadonlyArray<FlowNode<T>>, path: FlowPath, fn: (list: FlowNode<T>[]) => FlowNode<T>[]): FlowNode<T>[] {
  if (path.length === 0) return fn([...nodes]);
  const [seg, ...rest] = path;
  const node = nodes[seg.node];
  const section = node ? sectionOf(node, seg.part) : null;
  if (!node || !section) return [...nodes];
  const nextSection = { ...section, steps: updateList(section.steps, rest, fn) };
  return nodes.map((n, i) => (i === seg.node ? withSection(node, seg.part, nextSection) : n));
}

/** A new tree with the node at (path, index) replaced by fn(node). */
export function updateNode<T>(nodes: ReadonlyArray<FlowNode<T>>, path: FlowPath, index: number, fn: (node: FlowNode<T>) => FlowNode<T>): FlowNode<T>[] {
  return updateList(nodes, path, (list) => list.map((n, i) => (i === index ? fn(n) : n)));
}

function withSection<T>(node: FlowNode<T>, part: number | "otherwise", section: FlowSection<T>): FlowNode<T> {
  if (node.kind === "step") return node;
  if (part === "otherwise") return { ...node, otherwise: section };
  if (node.kind !== "branch") return node;
  return { ...node, sections: node.sections.map((s, i) => (i === part ? section : s)) };
}

export function insertNode<T>(nodes: ReadonlyArray<FlowNode<T>>, path: FlowPath, at: number, node: FlowNode<T>): FlowNode<T>[] {
  return updateList(nodes, path, (list) => [...list.slice(0, at), node, ...list.slice(at)]);
}

export function removeNode<T>(nodes: ReadonlyArray<FlowNode<T>>, path: FlowPath, at: number): FlowNode<T>[] {
  return updateList(nodes, path, (list) => list.filter((_, i) => i !== at));
}

/** Moves a node one place up (-1) or down (1) among its siblings (a block moves whole). */
export function moveNode<T>(nodes: ReadonlyArray<FlowNode<T>>, path: FlowPath, at: number, direction: -1 | 1): FlowNode<T>[] {
  return updateList(nodes, path, (list) => {
    const to = at + direction;
    if (to < 0 || to >= list.length || at < 0 || at >= list.length) return list;
    const next = [...list];
    [next[at], next[to]] = [next[to], next[at]];
    return next;
  });
}

/** Adds a section with a condition to the branch at (path, index), after its last one. */
export function addBranchSection<T>(nodes: ReadonlyArray<FlowNode<T>>, path: FlowPath, index: number, marker: T): FlowNode<T>[] {
  return updateNode(nodes, path, index, (node) => (node.kind === "branch" ? { ...node, sections: [...node.sections, { marker, steps: [] }] } : node));
}

/**
 * Removes a section with a condition from the branch at (path, index), with its steps; the branch keeps at least one.
 * firstMarker turns the marker that becomes the first section's into an "if" (the builder retypes branch_elif).
 */
export function removeBranchSection<T>(
  nodes: ReadonlyArray<FlowNode<T>>,
  path: FlowPath,
  index: number,
  part: number,
  firstMarker: (marker: T) => T,
): FlowNode<T>[] {
  return updateNode(nodes, path, index, (node) => {
    if (node.kind !== "branch" || node.sections.length <= 1) return node;
    const sections = node.sections.filter((_, i) => i !== part);
    if (part === 0) sections[0] = { ...sections[0], marker: firstMarker(sections[0].marker) };
    return { ...node, sections };
  });
}

/** Moves a branch's section with a condition one place up or down (the first section's marker stays an "if"). */
export function moveBranchSection<T>(
  nodes: ReadonlyArray<FlowNode<T>>,
  path: FlowPath,
  index: number,
  part: number,
  direction: -1 | 1,
  retype: (marker: T, first: boolean) => T,
): FlowNode<T>[] {
  return updateNode(nodes, path, index, (node) => {
    if (node.kind !== "branch") return node;
    const to = part + direction;
    if (to < 0 || to >= node.sections.length) return node;
    const sections = [...node.sections];
    [sections[part], sections[to]] = [sections[to], sections[part]];
    return { ...node, sections: sections.map((s, i) => (i === part || i === to ? { ...s, marker: retype(s.marker, i === 0) } : s)) };
  });
}

/** Adds (marker) or removes (null, with its steps) the "otherwise" section of a branch or an until-wait. */
export function setOtherwise<T>(nodes: ReadonlyArray<FlowNode<T>>, path: FlowPath, index: number, marker: T | null): FlowNode<T>[] {
  return updateNode(nodes, path, index, (node) => {
    if (node.kind === "step") return node;
    return { ...node, otherwise: marker === null ? null : { marker, steps: node.otherwise?.steps ?? [] } };
  });
}

/** How many steps a node holds, itself and its markers included (what removing it takes off the flat list). */
export function nodeSize<T>(node: FlowNode<T>): number {
  return flattenFlow([node]).length;
}

/** How many work steps and waits a node holds inside its sections (0 for a step): removing a block asks first when > 0. */
export function innerSteps<T>(node: FlowNode<T>): number {
  if (node.kind === "step") return 0;
  const sections = node.kind === "branch" ? [...node.sections, ...(node.otherwise ? [node.otherwise] : [])] : node.otherwise ? [node.otherwise] : [];
  return sections.reduce((sum, s) => sum + s.steps.reduce((n, child) => n + 1 + innerSteps(child), 0), 0);
}

/** Counts of a flat list, for the builder's limits (= flowProblem()'s counts). */
export function flowCounts(kinds: ReadonlyArray<FlowKind>): { total: number; work: number; waits: number; blocks: boolean } {
  return {
    total: kinds.length,
    work: kinds.filter((k) => k === "work").length,
    waits: kinds.filter((k) => k === "wait" || k === "until").length,
    blocks: kinds.some((k) => k !== "work"),
  };
}

export type AddKind = "work" | "wait" | "until" | "branch";

/** What a new node of a kind adds to the flat list: an until-wait brings its end, a branch its "if", its "otherwise" (owner (600) ב) and its end. */
export const ADD_SIZE: Record<AddKind, number> = { work: 1, wait: 1, until: 2, branch: 3 };

/**
 * Whether a node of a kind may be added to a list at a depth (= flowProblem()'s limits): 60 steps (10 without waits and
 * branches), 20 work steps, 10 waits, a block inside a block at most.
 */
export function canAdd(kinds: ReadonlyArray<FlowKind>, kind: AddKind, depth: number): boolean {
  const counts = flowCounts(kinds);
  const blocks = counts.blocks || kind !== "work";
  if (counts.total + ADD_SIZE[kind] > (blocks ? MAX_FLOW_STEPS : MAX_PLAIN_STEPS)) return false;
  if (kind === "work" && counts.work + 1 > MAX_WORK_STEPS) return false;
  if ((kind === "wait" || kind === "until") && counts.waits + 1 > MAX_WAITS) return false;
  if ((kind === "until" || kind === "branch") && depth >= MAX_FLOW_DEPTH) return false;
  return true;
}

/** Whether a branch may take one more section with a condition (5 at most) within the 60 steps. */
export function canAddSection(kinds: ReadonlyArray<FlowKind>, sections: number): boolean {
  return sections < MAX_BRANCH_SECTIONS && kinds.length + 1 <= MAX_FLOW_STEPS;
}

/** The number a person sees on each node ("צעד 3"), in reading order; markers get 0. */
export function stepNumbers(kinds: ReadonlyArray<FlowKind>): number[] {
  let n = 0;
  return kinds.map((kind) => (kind === "work" || kind === "wait" || kind === "until" || kind === "branch_if" ? (n += 1) : 0));
}

/** How deep the blocks inside a node go (0 for a step, 1 for a block of steps only, 2 for a block holding a block). */
export function blockDepth<T>(node: FlowNode<T>): number {
  if (node.kind === "step") return 0;
  const sections = node.kind === "branch" ? [...node.sections, ...(node.otherwise ? [node.otherwise] : [])] : node.otherwise ? [node.otherwise] : [];
  return 1 + Math.max(0, ...sections.flatMap((s) => s.steps.map(blockDepth)));
}

/** Every list of the tree: the root and each section of each block, in reading order. */
export function allLists<T>(nodes: ReadonlyArray<FlowNode<T>>, path: FlowPath = []): FlowPath[] {
  const out: FlowPath[] = [path];
  nodes.forEach((node, i) => {
    if (node.kind === "step") return;
    const parts: Array<number | "otherwise"> = node.kind === "branch" ? node.sections.map((_, k) => k) : [];
    if (node.otherwise) parts.push("otherwise");
    for (const part of parts) {
      const section = part === "otherwise" ? node.otherwise! : (node as Extract<FlowNode<T>, { kind: "branch" }>).sections[part];
      out.push(...allLists(section.steps, [...path, { node: i, part }]));
    }
  });
  return out;
}

const samePath = (a: FlowPath, b: FlowPath) => a.length === b.length && a.every((s, i) => s.node === b[i].node && s.part === b[i].part);

/**
 * The lists a node may move to (AUT-13, owner (599) ב): any list but its own, never inside itself, and only where its
 * blocks stay within MAX_FLOW_DEPTH (moving changes no count, so depth is the only limit that can break).
 */
export function moveTargets<T>(nodes: ReadonlyArray<FlowNode<T>>, path: FlowPath, at: number): FlowPath[] {
  const node = listAt(nodes, path)[at];
  if (!node) return [];
  const own = [...path, { node: at, part: 0 }];
  const depth = blockDepth(node);
  return allLists(nodes).filter(
    (target) =>
      !samePath(target, path) &&
      !(target.length > path.length && samePath(target.slice(0, path.length), path) && target[path.length].node === own[path.length].node) &&
      target.length + depth <= MAX_FLOW_DEPTH,
  );
}

/** Moves the node at (path, at) to the end of the list at target (a path of the tree before the move). */
export function moveNodeTo<T>(nodes: ReadonlyArray<FlowNode<T>>, path: FlowPath, at: number, target: FlowPath): FlowNode<T>[] {
  const node = listAt(nodes, path)[at];
  if (!node || !moveTargets(nodes, path, at).some((t) => samePath(t, target))) return [...nodes];
  const without = removeNode(nodes, path, at);
  // the removal moves the later siblings of the node one place up
  const shifted = target.map((seg, i) =>
    i === path.length && samePath(target.slice(0, path.length), path) && seg.node > at ? { ...seg, node: seg.node - 1 } : seg,
  );
  return updateList(without, shifted, (list) => [...list, node]);
}

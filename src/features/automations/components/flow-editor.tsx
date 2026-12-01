"use client";

import { useState, type ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { Button, IconButton } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { Select } from "@/components/ui/field";
import { PlusIcon, TrashIcon } from "@/components/ui/icons";
import { ReorderButtons } from "@/components/ui/reorder-buttons";

import { blankAction, DRAFT_KEY, type Draft } from "../builder-drafts";
import { ACTION_LABELS, type ActionType } from "../definitions";
import { FLOW_STEP_LABELS, MAX_FLOW_STEPS, MAX_WAITS } from "../flow";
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
  moveNodeTo,
  moveTargets,
  moveBranchSection,
  moveNode,
  parseFlow,
  removeBranchSection,
  removeNode,
  setOtherwise,
  stepNumbers,
  type AddKind,
  type FlowNode,
  type FlowPath,
} from "../flow-tree";

import { FlowCard, FlowConnector, FlowEnd, FlowSection } from "./flow-parts";

// AUT-13: the visual builder of a rule's steps. The steps stay the builder's flat list of drafts (what the server action
// reads); this editor shows them as cards top to bottom, with waits and branches as blocks, and edits the list through
// the tree of flow-tree.ts, so every change keeps a shape flowProblem() accepts.

type Item = { d: Draft; i: number };
type Node = FlowNode<Item>;

const ADD_LABELS: Record<AddKind, string> = {
  work: "פעולה",
  wait: "המתנה",
  until: "המתנה עד שתנאי מתקיים",
  branch: "פיצול לפי תנאים",
};

const item = (d: Draft): Item => ({ d, i: -1 });

type Props = {
  drafts: Draft[];
  onChange: (next: Draft[]) => void;
  // the work step types this rule's record type offers, and whether one may be picked now (plan, templates)
  actionOptions: ActionType[];
  offered: (type: ActionType, current: string) => boolean;
  // AUT-10 (owner (583) ב): waits and branches only with the plan's automation_flows key
  flows: boolean;
  // a button's rule never waits
  manual: boolean;
  // the fields of a step (or of a branch section's or an until-wait's conditions); number = the step's number
  renderFields: (draft: Draft, index: number, number: number) => ReactNode;
};

export function FlowEditor({
  drafts,
  onChange,
  actionOptions,
  offered,
  flows,
  manual,
  renderFields,
}: Props) {
  const [openSlot, setOpenSlot] = useState<string | null>(null);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  // AUT-13 (owner (599) ב): the card whose "move to" choices are open
  const [openMove, setOpenMove] = useState<string | null>(null);
  const tree = parseFlow(
    drafts.map((d, i) => ({ d, i })),
    (x) => draftFlowKind(x.d),
  );
  const kinds = drafts.map(draftFlowKind);
  const numbers = stepNumbers(kinds);
  const counts = flowCounts(kinds);
  // a section marker takes one more place in the list
  const room = kinds.length < MAX_FLOW_STEPS;
  const sectionInner = (steps: ReadonlyArray<Node>) =>
    steps.reduce((sum, child) => sum + 1 + innerSteps(child), 0);

  if (!tree) {
    // a saved rule always parses (the database checks it); this only guards a broken draft
    return (
      <div className="space-y-2">
        <p className="text-sm text-danger">
          המבנה של הצעדים לא שלם. אפשר להתחיל את הצעדים מחדש.
        </p>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => onChange([blankAction(actionOptions[0])])}
        >
          להתחיל מחדש
        </Button>
      </div>
    );
  }

  const commit = (next: Node[], focus?: Draft) => {
    onChange(flattenFlow(next).map((x) => x.d));
    setOpenSlot(null);
    setOpenMove(null);
    if (focus) setFocusKey(focus[DRAFT_KEY]);
  };
  const keyOf = (node: Node) =>
    node.kind === "branch" ? node.end.d[DRAFT_KEY] : node.step.d[DRAFT_KEY];
  const firstIndex = (node: Node) =>
    node.kind === "branch" ? node.sections[0].marker.i : node.step.i;

  function newNode(kind: AddKind): { node: Node; focus: Draft } {
    if (kind === "work") {
      const d = blankAction(actionOptions[0]);
      return { node: { kind: "step", step: item(d) }, focus: d };
    }
    if (kind === "wait") {
      const d = blankAction("wait");
      return { node: { kind: "step", step: item(d) }, focus: d };
    }
    if (kind === "until") {
      const d = blankAction("wait_until");
      return {
        node: {
          kind: "until",
          step: item(d),
          otherwise: null,
          end: item(blankAction("wait_end")),
        },
        focus: d,
      };
    }
    const d = blankAction("branch_if");
    return {
      node: {
        kind: "branch",
        sections: [{ marker: item(d), steps: [] }],
        // owner (600) ב: a new branch starts with "אם" and "אחרת"
        otherwise: { marker: item(blankAction("branch_else")), steps: [] },
        end: item(blankAction("branch_end")),
      },
      focus: d,
    };
  }

  // the kinds a person may add to a list at a depth now
  const addable = (depth: number): AddKind[] =>
    (["work", "wait", "until", "branch"] as const).filter(
      (kind) =>
        (kind === "work" ||
          (flows && !(manual && (kind === "wait" || kind === "until")))) &&
        canAdd(kinds, kind, depth),
    );

  function addSlot(path: FlowPath, at: number, where: string) {
    const id = `${path.map((s) => `${s.node}.${s.part}`).join("/")}@${at}`;
    const choices = addable(path.length);
    if (choices.length === 0) return <FlowConnector />;
    const open = openSlot === id;
    return (
      <div className="flex flex-col items-center">
        <FlowConnector />
        {open ? (
          <div
            role="group"
            aria-label={`הוספה ${where}`}
            className="flex flex-wrap justify-center gap-1.5 rounded-md border border-line bg-surface p-2"
          >
            {choices.map((kind) => (
              <Button
                key={kind}
                variant="secondary"
                size="sm"
                onClick={() => {
                  const { node, focus } = newNode(kind);
                  commit(insertNode(tree!, path, at, node), focus);
                }}
              >
                {ADD_LABELS[kind]}
              </Button>
            ))}
            <Button variant="ghost" size="sm" onClick={() => setOpenSlot(null)}>
              ביטול
            </Button>
          </div>
        ) : (
          <IconButton
            label={`הוספת צעד ${where}`}
            icon={<PlusIcon className="size-4.5" />}
            variant="secondary"
            aria-expanded={false}
            onClick={() => setOpenSlot(id)}
          />
        )}
        <FlowConnector />
      </div>
    );
  }

  function removeBlock(label: string, inside: number, onRemove: () => void) {
    if (inside === 0)
      return (
        <IconButton
          label={label}
          icon={<TrashIcon className="size-4.5" />}
          onClick={onRemove}
        />
      );
    return (
      <ConfirmButton
        title={`${label}?`}
        description={`יוסרו גם ${inside === 1 ? "הצעד שבתוכו" : `${inside} הצעדים שבתוכו`}.`}
        confirmLabel="כן, להסיר"
        action={async () => {
          onRemove();
          return { ok: true };
        }}
      >
        הסרה<span className="sr-only">: {label}</span>
      </ConfirmButton>
    );
  }

  function list(path: FlowPath, nodes: ReadonlyArray<Node>, where: string) {
    return (
      <ol className="list-none">
        <li>
          {addSlot(path, 0, nodes.length ? `בתחילת ${where}` : `ב${where}`)}
        </li>
        {nodes.map((node, at) => {
          const n = numbers[firstIndex(node)];
          return (
            <li key={keyOf(node)}>
              {nodeCard(node, path, at, nodes.length)}
              {addSlot(path, at + 1, `אחרי צעד ${n}`)}
            </li>
          );
        })}
      </ol>
    );
  }

  // the name of a list a card can move to
  function targetLabel(target: FlowPath): string {
    if (target.length === 0) return "הרשימה הראשית";
    const seg = target[target.length - 1];
    const owner = listAt(tree!, target.slice(0, -1))[seg.node];
    if (!owner) return "";
    const n = numbers[firstIndex(owner)];
    if (seg.part !== "otherwise") return `ענף ${seg.part + 1} של צעד ${n}`;
    return owner.kind === "until" ? `"אם התנאי לא התקיים" של צעד ${n}` : `"אחרת" של צעד ${n}`;
  }

  function nodeCard(node: Node, path: FlowPath, at: number, siblings: number) {
    const n = numbers[firstIndex(node)];
    const reorder = (
      <ReorderButtons
        name={`צעד ${n}`}
        first={at === 0}
        last={at === siblings - 1}
        onMove={(direction) => commit(moveNode(tree!, path, at, direction))}
      />
    );
    const remove = (label: string) =>
      removeBlock(label, innerSteps(node), () =>
        commit(removeNode(tree!, path, at)),
      );
    const focus = focusKey === keyOf(node);
    // AUT-13 (owner (599) ב): move the card into another section, or out of one (only where the limits hold)
    const targets = moveTargets(tree!, path, at);
    const moveOpen = openMove === keyOf(node);
    const moveButton =
      targets.length > 0 ? (
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={moveOpen}
          onClick={() => setOpenMove(moveOpen ? null : keyOf(node))}
        >
          העברה אל…
        </Button>
      ) : null;
    const movePanel = moveOpen ? (
      <div
        role="group"
        aria-label={`לאן להעביר את צעד ${n}`}
        className="flex flex-wrap gap-1.5 rounded-md border border-line bg-canvas p-2"
      >
        {targets.map((target) => (
          <Button
            key={target.map((seg) => `${seg.node}.${seg.part}`).join("/")}
            variant="secondary"
            size="sm"
            onClick={() => {
              commit(moveNodeTo(tree!, path, at, target));
              setFocusKey(keyOf(node));
            }}
          >
            {targetLabel(target)}
          </Button>
        ))}
        <Button variant="ghost" size="sm" onClick={() => setOpenMove(null)}>
          ביטול
        </Button>
      </div>
    ) : null;

    if (node.kind === "step") {
      const { d, i } = node.step;
      const isWait = d.type === "wait";
      const title = `צעד ${n} · ${isWait ? FLOW_STEP_LABELS.wait : (ACTION_LABELS[d.type as ActionType] ?? d.type)}`;
      const changeType = (type: string) => {
        const next = drafts.map((x, j) =>
          j === i
            ? {
                ...blankAction(type as ActionType | "wait"),
                [DRAFT_KEY]: x[DRAFT_KEY],
              }
            : x,
        );
        onChange(next);
      };
      return (
        <FlowCard
          title={title}
          kind={isWait ? <Badge tone="warning">המתנה</Badge> : null}
          focus={focus}
          top={movePanel}
          actions={
            <>
              {reorder}
              {moveButton}
              {remove(`הסרת צעד ${n}`)}
            </>
          }
        >
          <Select
            aria-label={`סוג פעולה ${n}`}
            controlSize="sm"
            className="w-full sm:w-64"
            value={d.type}
            onChange={(e) => changeType(e.target.value)}
          >
            {actionOptions
              .filter((type) => offered(type, d.type))
              .map((type) => (
                <option key={type} value={type}>
                  {ACTION_LABELS[type]}
                </option>
              ))}
            {isWait || (flows && !manual && counts.waits < MAX_WAITS) ? (
              <option value="wait">{FLOW_STEP_LABELS.wait}</option>
            ) : null}
          </Select>
          {renderFields(d, i, n)}
        </FlowCard>
      );
    }

    if (node.kind === "until") {
      const { d, i } = node.step;
      const inner: FlowPath = [...path, { node: at, part: "otherwise" }];
      return (
        <FlowCard
          title={`צעד ${n} · ${FLOW_STEP_LABELS.wait_until}`}
          kind={<Badge tone="warning">המתנה</Badge>}
          focus={focus}
          top={movePanel}
          actions={
            <>
              {reorder}
              {moveButton}
              {remove(`הסרת צעד ${n}`)}
            </>
          }
        >
          {renderFields(d, i, n)}
          {node.otherwise ? (
            <FlowSection
              title="אם התנאי לא התקיים עד הסוף"
              actions={removeBlock(
                `הסרת "אם התנאי לא התקיים" מצעד ${n}`,
                sectionInner(node.otherwise.steps),
                () => commit(setOtherwise(tree!, path, at, null)),
              )}
            >
              {list(
                inner,
                node.otherwise.steps,
                `"אם התנאי לא התקיים" של צעד ${n}`,
              )}
              <FlowEnd>כאן ההרצה נגמרת</FlowEnd>
            </FlowSection>
          ) : room ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() =>
                commit(
                  setOtherwise(tree!, path, at, item(blankAction("wait_else"))),
                )
              }
            >
              <PlusIcon className="size-4" />
              צעדים אם התנאי לא התקיים
            </Button>
          ) : null}
          <p className="text-sm text-ink-soft">
            כשהתנאי מתקיים ממשיכים לצעד שאחרי ההמתנה.
          </p>
        </FlowCard>
      );
    }

    const sections = node.sections;
    const retype = (marker: Item, first: boolean): Item => ({
      ...marker,
      d: { ...marker.d, type: first ? "branch_if" : "branch_elif" },
    });
    return (
      <FlowCard
        title={`צעד ${n} · פיצול`}
        kind={<Badge tone="accent">פיצול</Badge>}
        focus={focus}
        top={movePanel}
        actions={
          <>
            {reorder}
            {moveButton}
            {remove(`הסרת הפיצול, צעד ${n}`)}
          </>
        }
      >
        <p className="text-sm text-ink-soft">
          הענף הראשון שהתנאים שלו מתקיימים רץ. אחר כך ממשיכים לצעד שאחרי הפיצול.
        </p>
        {sections.map((section, k) => {
          const name = `ענף ${k + 1}`;
          return (
            <FlowSection
              key={section.marker.d[DRAFT_KEY]}
              title={`${name}: ${k === 0 ? "אם" : "אחרת אם"}`}
              actions={
                sections.length > 1 ? (
                  <>
                    <ReorderButtons
                      name={`${name} של צעד ${n}`}
                      first={k === 0}
                      last={k === sections.length - 1}
                      onMove={(direction) =>
                        commit(
                          moveBranchSection(
                            tree!,
                            path,
                            at,
                            k,
                            direction,
                            retype,
                          ),
                        )
                      }
                    />
                    {removeBlock(
                      `הסרת ${name} מצעד ${n}`,
                      sectionInner(section.steps),
                      () =>
                        commit(
                          removeBranchSection(tree!, path, at, k, (m) =>
                            retype(m, true),
                          ),
                        ),
                    )}
                  </>
                ) : null
              }
            >
              {renderFields(section.marker.d, section.marker.i, n)}
              {list(
                [...path, { node: at, part: k }],
                section.steps,
                `${name} של צעד ${n}`,
              )}
            </FlowSection>
          );
        })}
        {node.otherwise ? (
          <FlowSection
            title="אחרת"
            actions={removeBlock(
              `הסרת "אחרת" מצעד ${n}`,
              sectionInner(node.otherwise.steps),
              () => commit(setOtherwise(tree!, path, at, null)),
            )}
          >
            <p className="text-sm text-ink-soft">
              רץ כשאף ענף עם תנאי לא התאים.
            </p>
            {list(
              [...path, { node: at, part: "otherwise" }],
              node.otherwise.steps,
              `"אחרת" של צעד ${n}`,
            )}
          </FlowSection>
        ) : null}
        <div className="flex flex-wrap gap-2">
          {canAddSection(kinds, sections.length) ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() =>
                commit(
                  addBranchSection(
                    tree!,
                    path,
                    at,
                    item(blankAction("branch_elif")),
                  ),
                )
              }
            >
              <PlusIcon className="size-4" />
              ענף &quot;אחרת אם&quot;
            </Button>
          ) : null}
          {!node.otherwise && room ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() =>
                commit(
                  setOtherwise(
                    tree!,
                    path,
                    at,
                    item(blankAction("branch_else")),
                  ),
                )
              }
            >
              <PlusIcon className="size-4" />
              ענף &quot;אחרת&quot;
            </Button>
          ) : null}
        </div>
      </FlowCard>
    );
  }

  return (
    <div>
      {list([], tree, "האוטומציה")}
      {tree.length === 0 ? (
        <p className="mb-2 text-center text-sm text-ink-soft">
          עוד אין צעדים. מוסיפים צעד בכפתור +.
        </p>
      ) : null}
      <FlowEnd>סוף</FlowEnd>
    </div>
  );
}

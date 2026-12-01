import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";

import { FLOW_STEP_LABELS } from "../flow";
import { parseFlow, stepNumbers, storedFlowKind, type FlowNode } from "../flow-tree";

import { FlowCard, FlowConnector, FlowEnd, FlowSection } from "./flow-parts";

// AUT-13 (owner (601) ב): a saved rule's steps as the builder's cards, read only. texts[i] is describeRule()'s line for
// stored step i (the same words the builder's summary used before).

type Item = { i: number; type: string };
type Node = FlowNode<Item>;

type Props = {
  steps: ReadonlyArray<unknown>;
  texts: ReadonlyArray<string>;
};

export function FlowView({ steps, texts }: Props) {
  const items = steps.map((step, i) => ({ i, type: typeof (step as { type?: unknown })?.type === "string" ? (step as { type: string }).type : "" }));
  const kinds = steps.map(storedFlowKind);
  const tree = parseFlow(items, (x) => kinds[x.i]);
  if (!tree) {
    // a saved rule always parses (the database checks it); this only guards a broken row
    return (
      <ol className="ms-5 list-decimal">
        {texts.map((text, i) => (
          <li key={i}>{text}</li>
        ))}
      </ol>
    );
  }
  const numbers = stepNumbers(kinds);
  const first = (node: Node) => (node.kind === "branch" ? node.sections[0].marker.i : node.step.i);

  function list(nodes: ReadonlyArray<Node>, empty: string): ReactNode {
    if (nodes.length === 0) return <p className="text-sm text-ink-soft">{empty}</p>;
    return (
      <ol className="list-none">
        {nodes.map((node, at) => (
          <li key={first(node)}>
            {at > 0 ? <FlowConnector /> : null}
            {card(node)}
          </li>
        ))}
      </ol>
    );
  }

  function card(node: Node): ReactNode {
    const n = numbers[first(node)];
    if (node.kind === "step") {
      const wait = node.step.type === "wait";
      return (
        <FlowCard title={`צעד ${n}`} kind={wait ? <Badge tone="warning">המתנה</Badge> : null}>
          <p className="text-md break-words">{texts[node.step.i]}</p>
        </FlowCard>
      );
    }
    if (node.kind === "until") {
      return (
        <FlowCard title={`צעד ${n} · ${FLOW_STEP_LABELS.wait_until}`} kind={<Badge tone="warning">המתנה</Badge>}>
          <p className="text-md break-words">{texts[node.step.i]}</p>
          {node.otherwise ? (
            <FlowSection title="אם התנאי לא התקיים עד הסוף">
              {list(node.otherwise.steps, "אין צעדים.")}
              <FlowEnd>כאן ההרצה נגמרת</FlowEnd>
            </FlowSection>
          ) : null}
          <p className="text-sm text-ink-soft">כשהתנאי מתקיים ממשיכים לצעד שאחרי ההמתנה.</p>
        </FlowCard>
      );
    }
    return (
      <FlowCard title={`צעד ${n} · פיצול`} kind={<Badge tone="accent">פיצול</Badge>}>
        {node.sections.map((section, k) => (
          <FlowSection key={section.marker.i} title={`ענף ${k + 1}: ${k === 0 ? "אם" : "אחרת אם"}`}>
            <p className="text-sm break-words">{texts[section.marker.i]}</p>
            {list(section.steps, "אין צעדים בענף הזה.")}
          </FlowSection>
        ))}
        {node.otherwise ? <FlowSection title="אחרת">{list(node.otherwise.steps, "אין צעדים בענף הזה.")}</FlowSection> : null}
      </FlowCard>
    );
  }

  return (
    <div>
      {list(tree, "אין צעדים.")}
      <FlowConnector />
      <FlowEnd>סוף</FlowEnd>
    </div>
  );
}

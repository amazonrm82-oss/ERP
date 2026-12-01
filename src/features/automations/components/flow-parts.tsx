"use client";

import { useEffect, useRef, type ReactNode } from "react";

import { cn } from "@/lib/cn";

// AUT-13: the pieces of the visual automation builder, drawn top to bottom (also shown in the design gallery).

/** The line between two cards of the flow. */
export function FlowConnector({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cn("mx-auto h-4 w-px bg-line-strong", className)} />;
}

type CardProps = {
  // a short title ("צעד 3 · יצירת משימה"), the card's heading
  title: string;
  // what the card is, before the title ("המתנה", "פיצול")
  kind?: ReactNode;
  // buttons at the end of the header (move, remove)
  actions?: ReactNode;
  // moves the focus to the card's title once (a card just added or moved)
  focus?: boolean;
  // shown at the top of the card's body (the "move to" choices)
  top?: ReactNode;
  children?: ReactNode;
  className?: string;
};

/** One card of the flow: the trigger, the conditions, a step, a wait or a branch. */
export function FlowCard({ title, kind, actions, focus, top, children, className }: CardProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focus) heading.current?.focus();
  }, [focus]);
  return (
    // no aria-label on the card: its heading names it, and a label would also be found by "find the field labelled …"
    <div className={cn("rounded-lg border border-line bg-surface", className)}>
      <div className="flex min-h-12 flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-1.5 sm:px-4">
        <h3 ref={heading} tabIndex={-1} className="flex min-w-0 items-center gap-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
          {kind}
          <span className="min-w-0 break-words">{title}</span>
        </h3>
        {actions ? <div className="flex items-center gap-1">{actions}</div> : null}
      </div>
      {children || top ? (
        <div className="space-y-3 p-3 sm:p-4">
          {top}
          {children}
        </div>
      ) : null}
    </div>
  );
}

/** A section inside a block: a branch's "אם", "אחרת אם" or "אחרת", or an until-wait's "otherwise". */
export function FlowSection({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="rounded-md border border-line border-s-4 border-s-accent bg-canvas p-2 sm:p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-semibold">{title}</h4>
        {actions ? <div className="flex items-center gap-1">{actions}</div> : null}
      </div>
      <div className="space-y-2">{children}</div>
    </div>
  );
}

/** The end of the flow, or of a section ("ההרצה נגמרת"). */
export function FlowEnd({ children }: { children: ReactNode }) {
  return (
    <div className="flex justify-center">
      <span className="rounded-full border border-line bg-surface px-3 py-1 text-caption text-ink-soft">{children}</span>
    </div>
  );
}

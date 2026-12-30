"use client";

import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";

import { ChevronDownIcon } from "@/components/ui/icons";
import { cn } from "@/lib/cn";

import {
  COLLAPSIBLE_ERROR_SELECTOR,
  collapsibleDomState,
  collapsibleExpanded,
  hashTarget,
  type CollapsibleState,
} from "./collapsible-card-logic";

type Ctx = { titleId: string; bodyId: string; expanded: boolean; toggle: () => void };

const CollapsibleContext = createContext<Ctx | null>(null);

type Props = {
  // the id of the wrapped card's CardHeader title: that title becomes the button that opens and closes the card
  titleId: string;
  // known on the server: the section holds something (a count above 0, a tag). A card that reads its own data marks
  // itself instead (data-has-content on its Card)
  hasContent?: boolean;
  id?: string;
  className?: string;
  // one Card (a <section> with a CardHeader first); a component that renders nothing leaves the wrapper empty and hidden
  children: ReactNode;
};

/**
 * issue #32 1.4 (owner 30 December 2026): a secondary card shown collapsed: only its header (its own title, with the count
 * it already shows, and its own actions) until the title is pressed. Everything stays in the HTML. It opens by itself when
 * it holds something, when a link (#hash) points into it, when a field in it is refused or marked invalid, or when one of
 * its header's own actions is used.
 */
export function CollapsibleCard({ titleId, hasContent = false, id, className, children }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  // the card's body, named for the toggle's aria-controls (CardBody takes no id of its own)
  const bodyId = useId();
  const [state, setState] = useState<CollapsibleState>("auto");
  // a card streamed in after the page marks its own content
  const [marked, setMarked] = useState(false);
  const expanded = collapsibleExpanded(state, hasContent || marked);
  const toggle = useCallback(() => setState(expanded ? "closed" : "open"), [expanded]);

  useEffect(() => {
    const box = ref.current;
    if (!box) return;
    const look = () => {
      const body = box.querySelector(":scope > section > :nth-child(2)");
      if (body && !body.id) body.id = bodyId;
      setMarked(box.querySelector("[data-has-content]") !== null);
      if (box.querySelector(COLLAPSIBLE_ERROR_SELECTOR)) setState("open");
    };
    const reveal = () => {
      const target = hashTarget(window.location.hash);
      const element = target ? document.getElementById(target) : null;
      if (!element || !box.contains(element)) return;
      setState("open");
      // the browser could not scroll to it while it was hidden
      requestAnimationFrame(() => element.scrollIntoView({ block: "start" }));
    };
    // a refused required field: the browser fires "invalid" on it even while it is hidden
    const invalid = () => setState("open");
    look();
    reveal();
    const observer = new MutationObserver(look);
    observer.observe(box, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-has-content", "aria-invalid", "role"] });
    window.addEventListener("hashchange", reveal);
    box.addEventListener("invalid", invalid, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("hashchange", reveal);
      box.removeEventListener("invalid", invalid, true);
    };
  }, [bodyId]);

  return (
    <CollapsibleContext.Provider value={{ titleId, bodyId, expanded, toggle }}>
      <div
        ref={ref}
        id={id}
        data-collapsible=""
        data-state={collapsibleDomState(state, hasContent)}
        // an action of the card's own header (e.g. "עריכת תגיות") opens the card, so what it opens is seen
        onClickCapture={(event) => {
          const head = ref.current?.querySelector(":scope > section > :first-child");
          const target = event.target as Node;
          if (head?.contains(target) && !(target instanceof Element && target.closest("[data-collapsible-toggle]"))) setState("open");
        }}
        className={cn(
          "empty:hidden",
          // hidden on the screen only: on paper a collapsed card prints whole, as before
          "[@media_screen]:[&[data-state=closed]>section>:not(:first-child)]:hidden [@media_screen]:[&[data-state=closed]>section>:first-child]:border-b-0",
          "[@media_screen]:[&[data-state=auto]:not(:has([data-has-content]))>section>:not(:first-child)]:hidden [@media_screen]:[&[data-state=auto]:not(:has([data-has-content]))>section>:first-child]:border-b-0",
          className,
        )}
      >
        {children}
      </div>
    </CollapsibleContext.Provider>
  );
}

/**
 * The title of a CardHeader. Inside a CollapsibleCard whose title it is, the title is the button that opens and closes the
 * card (the heading keeps its name; the arrow is decoration); anywhere else it is the plain heading it always was.
 */
export function CardTitle({ id, title }: { id?: string; title: string }) {
  const context = useContext(CollapsibleContext);
  if (!context || !id || context.titleId !== id) {
    return (
      <h2 id={id} className="text-section font-section">
        {title}
      </h2>
    );
  }
  return (
    <h2 id={id} className="text-section font-section">
      <button
        type="button"
        data-collapsible-toggle=""
        aria-expanded={context.expanded}
        aria-controls={context.bodyId}
        onClick={context.toggle}
        className="-mx-1 inline-flex min-h-10 items-center gap-2 rounded-md px-1 text-start hover:text-accent-strong"
      >
        {title}
        <ChevronDownIcon className={cn("size-5 shrink-0 text-ink-soft transition-transform", context.expanded && "rotate-180")} />
      </button>
    </h2>
  );
}

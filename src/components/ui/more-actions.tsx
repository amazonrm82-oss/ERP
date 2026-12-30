"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { buttonClasses } from "@/components/ui/button";
import { ChevronDownIcon } from "@/components/ui/icons";
import { cn } from "@/lib/cn";

// issue #30 (owner (1076) ב): the one label of every menu that gathers a screen's secondary actions
export const MORE_ACTIONS_LABEL = "עוד פעולות";

type Props = {
  // the actions themselves (buttons, links, buttons that open their own window); they keep working exactly as before.
  // A function gets `close`, for an action that should close the panel when it is used
  children: ReactNode | ((close: () => void) => ReactNode);
  // read after the label by screen readers only, when a screen has one menu per row (": <the task's title>")
  srLabel?: string;
  // which edge of the button the panel lines up with on a computer
  align?: "start" | "end";
  // the trigger's size: "sm" beside small buttons (a record's header), "md" in a page header
  size?: "sm" | "md";
  // a quiet trigger with no frame, for a row of a list (tasks)
  quiet?: boolean;
  className?: string;
  panelClassName?: string;
};

/**
 * "עוד פעולות" (issue #30): a button that opens a panel holding a screen's secondary actions. Opens on a click, Enter or
 * Space; Escape and a click outside close it, and focus goes back to the button.
 *
 * Unlike Popover, the actions stay mounted while the panel is closed (hidden), so an action that opens its own window
 * (a native <dialog> inside the panel) keeps its state, and the panel never closes while such a window is open: the
 * window's own Escape closes the window only. On a phone the panel is pinned to both edges of the screen.
 */
export function MoreActions({ children, srLabel, align = "end", size = "sm", quiet = false, className, panelClassName }: Props) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  // set when a click outside closed the panel: focus then stays where the person clicked
  const closedOutside = useRef(false);

  useEffect(() => {
    if (!open) return;
    // an action's own window is open inside the panel (a native <dialog>, or a Popover's role="dialog" panel):
    // leave everything to it, so its Escape or outside click closes only that window
    const nestedOpen = () => {
      const panel = panelRef.current;
      if (!panel) return false;
      return Boolean(panel.querySelector('dialog[open], [role="dialog"]:not([hidden])'));
    };
    // the event comes from inside such a window (one that is not this panel itself)
    const fromNested = (target: EventTarget | null) => {
      if (!(target instanceof Element)) return false;
      if (target.closest("dialog")) return true;
      const holder = target.closest('[role="dialog"]');
      return holder !== null && holder !== panelRef.current;
    };
    function onPointer(event: PointerEvent) {
      if (nestedOpen() || fromNested(event.target)) return;
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        closedOutside.current = true;
        setOpen(false);
      }
    }
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape" || nestedOpen() || fromNested(event.target)) return;
      buttonRef.current?.focus();
      setOpen(false);
    }
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // when the panel closes with focus inside it (an action that closes it), focus goes back to the button; never after a
  // click outside, where focus belongs to what was clicked
  const wasOpen = useRef(false);
  useEffect(() => {
    const active = document.activeElement;
    if (wasOpen.current && !open && !closedOutside.current && (active === document.body || panelRef.current?.contains(active))) buttonRef.current?.focus();
    if (!open) closedOutside.current = false;
    wasOpen.current = open;
  }, [open]);

  return (
    <div ref={rootRef} className={cn("relative inline-block print:hidden", className)}>
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
        className={quiet ? buttonClasses("ghost", "sm", "text-ink-soft") : buttonClasses("secondary", size)}
      >
        {MORE_ACTIONS_LABEL}
        {srLabel ? <span className="sr-only">: {srLabel}</span> : null}
        <ChevronDownIcon className={cn("size-4 transition-transform", open && "rotate-180")} />
      </button>
      <div
        ref={panelRef}
        id={panelId}
        role="dialog"
        aria-label={MORE_ACTIONS_LABEL}
        hidden={!open}
        className={cn(
          "z-40 flex flex-col items-stretch gap-1 rounded-lg border border-line bg-surface p-2 text-ink shadow-lg",
          // phone: pinned to the screen edges, under the top bar, scrolling inside
          "max-sm:fixed max-sm:inset-x-2 max-sm:top-16 max-sm:max-h-[calc(100dvh-10rem)] max-sm:overflow-y-auto",
          // computer: under the button
          "sm:absolute sm:top-full sm:mt-2 sm:w-max sm:max-w-80 sm:min-w-56",
          align === "end" ? "sm:end-0" : "sm:start-0",
          // each action fills the row, its text at the start, like a menu
          // (an action's own <dialog> is left alone)
          "[&>:not(dialog)]:w-full [&>:not(dialog)>a]:w-full [&>:not(dialog)>button]:w-full",
          "[&>a]:justify-start [&>button]:justify-start [&>:not(dialog)>a]:justify-start [&>:not(dialog)>button]:justify-start",
          panelClassName,
        )}
      >
        {typeof children === "function" ? children(() => setOpen(false)) : children}
      </div>
    </div>
  );
}

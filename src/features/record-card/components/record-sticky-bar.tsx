"use client";

import { useEffect, useRef, type ReactNode } from "react";

import { cn } from "@/lib/cn";

import { jumpPaddingTop } from "../sticky";

type Props = {
  // the record's name, its badge and actions, and its contact details
  children: ReactNode;
  // issue #32 1.3: the jump links under it (anchor links to the sections of the card; no page load)
  links: Array<{ href: string; label: string }>;
};

/**
 * issue #32 1.2 / 1.3 (owner 30 December 2026): the record card's top part stays in place while the page scrolls.
 * From 768px up the whole part (name, badge, actions, contact details and the jump links) is sticky under the app's top
 * bar; on a phone only the one row of jump links is (the rest would cover too much of a small screen). While it is on the
 * page the document's scroll padding grows by its height, so a section or a timeline entry reached by a link or by the
 * keyboard is never hidden under it.
 */
export function RecordStickyBar({ children, links }: Props) {
  const boxRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const box = boxRef.current;
    const nav = navRef.current;
    if (!box || !nav) return;
    const root = document.documentElement;
    const before = root.style.scrollPaddingTop;
    const measure = () => {
      // on a phone the box is `display: contents` and only the links row sticks
      const sticky = getComputedStyle(box).position === "sticky";
      root.style.scrollPaddingTop = jumpPaddingTop(sticky ? box.offsetHeight : nav.offsetHeight);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    observer.observe(nav);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
      root.style.scrollPaddingTop = before;
    };
  }, []);

  return (
    <div
      ref={boxRef}
      data-record-sticky=""
      className="mb-5 max-md:contents md:sticky md:top-14 md:z-[5] md:-mx-6 md:border-b md:border-line md:bg-canvas md:px-6 md:pt-3 md:pb-2 print:static print:mx-0 print:border-0 print:p-0"
    >
      {children}
      <div
        ref={navRef}
        className={cn(
          "print:hidden",
          // a phone: the row alone sticks, scrolls sideways when it does not fit
          "max-md:sticky max-md:top-14 max-md:z-[5] max-md:-mx-4 max-md:mb-5 max-md:border-b max-md:border-line max-md:bg-canvas max-md:px-4 sm:max-md:-mx-6 sm:max-md:px-6",
          "md:mt-2",
        )}
      >
        <ul className="-mb-px flex gap-1 overflow-x-auto py-1.5 [scrollbar-width:none]">
          {links.map((link) => (
            <li key={link.href} className="shrink-0">
              <a
                href={link.href}
                className="inline-flex min-h-9 items-center rounded-md px-3 text-sm font-medium text-ink-soft hover:bg-surface hover:text-ink"
              >
                {link.label}
              </a>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

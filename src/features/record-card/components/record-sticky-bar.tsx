"use client";

import { useEffect, useRef, type ReactNode } from "react";

import { cn } from "@/lib/cn";

import { jumpPaddingTop } from "../sticky";

type Props = {
  // the record's name, its badge and its actions: one row
  head: ReactNode;
  // the contact details row, under the head
  children?: ReactNode;
  // issue #32 1.3: the jump links under it (anchor links to the sections of the card; no page load)
  links: Array<{ href: string; label: string }>;
};


/**
 * issue #32 1.2 / 1.3 (owner 30 December 2026): the record card's top part stays in place while the page scrolls.
 * From 768px up, in a tall window, the whole part (name, badge, actions, contact details and the jump links) is sticky
 * under the app's top bar; in a short window (up to 800px high) only the name row and the links row are, and the contact
 * row between them scrolls away as part of the page; on a phone only the one row of jump links is. Nothing moves in the
 * DOM between these. While it is on the page the document's scroll padding grows by the sticky height, so a section or a
 * timeline entry reached by a link or by the keyboard is never hidden under it.
 */
export function RecordStickyBar({ head, children, links }: Props) {
  const boxRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const box = boxRef.current;
    const headRow = headRef.current;
    const nav = navRef.current;
    if (!box || !headRow || !nav) return;
    const root = document.documentElement;
    const before = root.style.scrollPaddingTop;
    const measure = () => {
      // display: contents keeps the computed position, so both are read
      const sticky = (element: HTMLElement) => {
        const style = getComputedStyle(element);
        return style.position === "sticky" && style.display !== "contents";
      };
      // the links row sits right under the sticky head row in a short window
      box.style.setProperty("--mx-record-head", `${Math.ceil(headRow.offsetHeight)}px`);
      const height = sticky(box) ? box.offsetHeight : sticky(headRow) ? headRow.offsetHeight + nav.offsetHeight : nav.offsetHeight;
      root.style.scrollPaddingTop = jumpPaddingTop(height);
    };
    measure();
    // a link opened with a #hash: the browser scrolled to it before the padding grew, so scroll to it again
    const target = window.location.hash ? document.getElementById(decodeHash(window.location.hash)) : null;
    const frame = target ? requestAnimationFrame(() => target.scrollIntoView({ block: "start" })) : 0;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    observer.observe(headRow);
    observer.observe(nav);
    window.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", measure);
      root.style.scrollPaddingTop = before;
    };
  }, []);

  return (
    <div
      ref={boxRef}
      data-record-sticky=""
      className={cn(
        "mb-5 max-md:contents",
        "md:sticky md:top-14 md:z-[5] md:-mx-6 md:border-b md:border-line md:bg-canvas md:px-6 md:pt-3 md:pb-2",
        "[@media(min-width:48rem)_and_(max-height:50rem)]:contents",
        "print:static print:mx-0 print:border-0 print:p-0",
      )}
    >
      <div
        ref={headRef}
        className={cn(
          // a short window: the head row sticks (above the links row, so the "עוד פעולות" panel opens over it), the contact row
          // under it scrolls away
          "[@media(min-width:48rem)_and_(max-height:50rem)]:sticky [@media(min-width:48rem)_and_(max-height:50rem)]:top-14 [@media(min-width:48rem)_and_(max-height:50rem)]:z-[6] [@media(min-width:48rem)_and_(max-height:50rem)]:-mx-6 [@media(min-width:48rem)_and_(max-height:50rem)]:bg-canvas [@media(min-width:48rem)_and_(max-height:50rem)]:px-6 [@media(min-width:48rem)_and_(max-height:50rem)]:pt-3 [@media(min-width:48rem)_and_(max-height:50rem)]:pb-2", "print:static")}
      >
        {head}
      </div>
      {children}
      <div
        ref={navRef}
        className={cn(
          "print:hidden",
          // a phone: the row alone sticks, scrolls sideways when it does not fit
          "max-md:sticky max-md:top-14 max-md:z-[5] max-md:-mx-4 max-md:mb-5 max-md:border-b max-md:border-line max-md:bg-canvas max-md:px-4 sm:max-md:-mx-6 sm:max-md:px-6",
          "md:mt-2",
          // a short window: sticks right under the head row
          "[@media(min-width:48rem)_and_(max-height:50rem)]:sticky [@media(min-width:48rem)_and_(max-height:50rem)]:top-[calc(3.5rem+var(--mx-record-head,0px))] [@media(min-width:48rem)_and_(max-height:50rem)]:z-[5] [@media(min-width:48rem)_and_(max-height:50rem)]:-mx-6 [@media(min-width:48rem)_and_(max-height:50rem)]:mb-5 [@media(min-width:48rem)_and_(max-height:50rem)]:border-b [@media(min-width:48rem)_and_(max-height:50rem)]:border-line [@media(min-width:48rem)_and_(max-height:50rem)]:bg-canvas [@media(min-width:48rem)_and_(max-height:50rem)]:px-6",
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

function decodeHash(hash: string): string {
  try {
    return decodeURIComponent(hash.slice(1));
  } catch {
    return hash.slice(1);
  }
}

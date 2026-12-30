"use client";

import Link from "next/link";
import { useRef } from "react";

import { buttonClasses } from "@/components/ui/button";
import { ChevronDownIcon } from "@/components/ui/icons";
import { cn } from "@/lib/cn";

import type { TabItem } from "./tabs";

/**
 * Issue #30: a row of filter tabs drawn as one dropdown (the conversations' status and channel). A <details> that works
 * without script: its summary shows the current choice (named by the tabs' own label for screen readers), its panel lists
 * the same links as the tabs, the current one marked aria-current="page". Choosing a link opens it, as a tab did; moving
 * through the list with the keyboard changes nothing until a link is followed. With script, Escape closes it.
 */
export function LinkSelect({ items, label, className }: { items: TabItem[]; label: string; className?: string }) {
  const ref = useRef<HTMLDetailsElement>(null);
  const current = items.find((item) => item.current) ?? items[0];
  return (
    <details
      ref={ref}
      className={cn("relative", className)}
      onKeyDown={(event) => {
        if (event.key === "Escape" && ref.current?.open) {
          event.preventDefault();
          ref.current.open = false;
          ref.current.querySelector("summary")?.focus();
        }
      }}
    >
      <summary className={buttonClasses("secondary", "sm", "cursor-pointer list-none [&::-webkit-details-marker]:hidden")}>
        <span className="sr-only">{label}: </span>
        {current?.label}
        <ChevronDownIcon className="size-4" />
      </summary>
      <ul
        aria-label={label}
        className="z-30 mt-2 rounded-lg border border-line bg-surface p-1 shadow-lg max-sm:fixed max-sm:inset-x-2 max-sm:max-h-[calc(100dvh-10rem)] max-sm:overflow-y-auto sm:absolute sm:start-0 sm:min-w-48"
      >
        {items.map((item) => (
          <li key={item.href}>
            <Link
              href={item.href}
              aria-current={item.current ? "page" : undefined}
              onClick={() => {
                if (ref.current) ref.current.open = false;
              }}
              className={cn(
                "flex min-h-11 items-center rounded-md px-3 text-md hover:bg-canvas focus-visible:bg-canvas",
                item.current ? "font-semibold text-ink" : "text-ink-soft",
              )}
            >
              {item.label}
            </Link>
          </li>
        ))}
      </ul>
    </details>
  );
}

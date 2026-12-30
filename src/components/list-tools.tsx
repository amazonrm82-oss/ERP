"use client";

import { useId, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { SettingsIcon } from "@/components/ui/icons";
import { cn } from "@/lib/cn";

type Props = {
  // how many filters are on, shown on the button so a filtered list is never a surprise
  active?: number;
  // issue #30: the list's search form. On a computer it opens the one toolbar row; on a phone it stays in sight under
  // the "סינון ותצוגה" button, where it was before
  search?: ReactNode;
  children: ReactNode;
};

/**
 * A list's tools (saved views, filters, columns, export, view switch). On a
 * computer they sit above the list; on a phone they wait behind one button,
 * "סינון ותצוגה", so the first record is the first thing on the screen (FXU-02).
 *
 * Issue #30: on a computer the tools are one card, the top of the table's card (globals.css joins a table that follows
 * in a [data-list-body] box), and it marks the page as a list page, so the business frame lets it use the full width.
 */
export function ListTools({ active = 0, search, children }: Props) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div data-list-tools="" data-wide-page="" className={cn(search ? "mb-4" : "mb-3", "md:mb-3 md:rounded-lg md:border md:border-line md:bg-surface md:p-3")}>
      <div className={cn("flex flex-col gap-3", search ? "md:flex-row md:flex-wrap md:items-start" : null)}>
        {search ? <div className="order-last min-w-0 md:order-first md:flex-[1_1_22rem]">{search}</div> : null}
        <Button variant="secondary" size="sm" className="self-start md:hidden" aria-expanded={open} aria-controls={id} onClick={() => setOpen((v) => !v)}>
          <SettingsIcon className="size-4.5" />
          סינון ותצוגה
          {active > 0 ? <span className="rounded-full bg-accent px-1.5 text-caption font-semibold text-on-accent tabular-nums">{active}</span> : null}
        </Button>
        <div id={id} className={cn(open ? "flex" : "hidden", "flex-col gap-3 md:contents")}>
          {children}
        </div>
      </div>
    </div>
  );
}

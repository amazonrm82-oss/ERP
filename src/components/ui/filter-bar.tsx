import Link from "next/link";
import type { ReactNode } from "react";

import { buttonClasses } from "@/components/ui/button";
import { cn } from "@/lib/cn";

type FilterBarProps = {
  // names the form for screen readers ("סינון הזמנות")
  label: string;
  // the list's own path; without it the form sends to the page it is on
  action?: string;
  // "search" for a box that looks something up rather than narrowing a list
  role?: "search";
  submitLabel?: string;
  // shown while a filter is set: back to the list without any filter
  clearHref?: string | null;
  // space under the bar; a bar inside a card passes false
  spaced?: boolean;
  children: ReactNode;
};

/**
 * 1048 (owner): the filter row above a list (orders, quotes, documents, payments, the audit logs). A plain GET form, so
 * every filter stays a URL parameter and works without script; the fields wrap at 360px. Fields go in FilterField.
 */
export function FilterBar({ label, action, role, submitLabel = "הצגה", clearHref, spaced = true, children }: FilterBarProps) {
  return (
    <form method="get" action={action} role={role} aria-label={label} className={cn("flex flex-wrap items-end gap-3", spaced && "mb-5")}>
      {children}
      <button type="submit" className={buttonClasses("secondary", "md")}>
        {submitLabel}
      </button>
      {clearHref ? (
        <Link href={clearHref} className={buttonClasses("ghost", "md")}>
          ניקוי הסינון
        </Link>
      ) : null}
    </form>
  );
}

/** One filter of a FilterBar: its name above the control (a Select or an Input), the whole thing one label. */
export function FilterField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label>
      <span className="mb-1.5 block text-sm font-medium">{label}</span>
      {children}
    </label>
  );
}

import { IntentLink } from "@/components/ui/intent-link";
import type { ComponentProps, ReactNode } from "react";

import { cn } from "@/lib/cn";

/**
 * A data table. It scrolls sideways inside its own box, never the page (360px).
 * The caption names the table for screen readers; hide it when a heading above says the same.
 */
export function Table({
  caption,
  hideCaption,
  className,
  tableClassName,
  inCard,
  children,
}: {
  caption: string;
  hideCaption?: boolean;
  className?: string;
  // on the table itself: a minimum width so many columns scroll sideways instead of squeezing (min-w-[36rem])
  tableClassName?: string;
  // inside a Card under its CardHeader: the card is the box, so the table draws no border of its own
  inCard?: boolean;
  children: ReactNode;
}) {
  return (
    // FXA-09: the box that scrolls sideways is reachable and named, so a keyboard can scroll it
    <div role="region" aria-label={caption} tabIndex={0} className={cn("overflow-x-auto", inCard ? "rounded-b-lg" : "rounded-lg border border-line bg-surface", className)}>
      <table className={cn("w-full border-collapse text-md", tableClassName)}>
        <caption className={cn("px-4 py-3 text-start font-semibold", hideCaption && "sr-only")}>{caption}</caption>
        {children}
      </table>
    </div>
  );
}

export function Th({ className, scope = "col", ...props }: ComponentProps<"th">) {
  return (
    <th
      scope={scope}
      className={cn("border-b border-line bg-canvas px-4 py-2.5 text-start text-sm font-medium whitespace-nowrap text-ink-soft", className)}
      {...props}
    />
  );
}

export function Td({ className, ...props }: ComponentProps<"td">) {
  return <td className={cn("border-b border-line px-4 py-3 align-middle", className)} {...props} />;
}

export function Tr({ className, ...props }: ComponentProps<"tr">) {
  // the last body row drops its line (the box has a border); a row header there too, never a header row in <thead>
  return <tr className={cn("last:[&>td]:border-b-0 [tbody>&:last-child>th]:border-b-0 [tbody>&]:hover:bg-canvas", className)} {...props} />;
}

/** The cell that names its row (a person's name in a per-rep report): read by screen readers before each value. */
export function RowHeader({ className, ...props }: ComponentProps<"th">) {
  return <th scope="row" className={cn("border-b border-line px-4 py-3 text-start align-middle font-medium", className)} {...props} />;
}

/** A totals row under the body: a line above it, the canvas shade and bold numbers. Put Td / RowHeader cells inside. */
export function TableFoot({ children }: { children: ReactNode }) {
  return <tfoot className="border-t-2 border-line bg-canvas font-semibold [&_td]:border-b-0 [&_th]:border-b-0">{children}</tfoot>;
}

type ListCardProps = {
  href: string;
  title: string;
  // a line under the title: company, phone, amount
  subtitle?: ReactNode;
  // badges or a date on the far side
  meta?: ReactNode;
  className?: string;
};

/** One row of a list as a card: what a phone shows instead of a wide table. */
export function ListCard({ href, title, subtitle, meta, className }: ListCardProps) {
  return (
    <li>
      <IntentLink href={href} className={cn("flex min-h-14 items-center justify-between gap-3 rounded-lg border border-line bg-surface px-4 py-3 hover:bg-canvas", className)}>
        <span className="min-w-0">
          <span className="block truncate font-medium text-ink">{title}</span>
          {subtitle ? <span className="block truncate text-sm text-ink-soft">{subtitle}</span> : null}
        </span>
        {meta ? <span className="flex shrink-0 items-center gap-2">{meta}</span> : null}
      </IntentLink>
    </li>
  );
}

/** The list that holds ListCards (each one is an <li>). */
export function ListCards({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <ul aria-label={label} className={cn("flex flex-col gap-2", className)}>
      {children}
    </ul>
  );
}

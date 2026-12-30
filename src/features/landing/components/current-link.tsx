"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

import { linkCurrent, onIndustryPage } from "../site-nav";

/** Issue 31 (1.2): a site link that says it is the current page (`aria-current`, styled by the bar and the footer). */
export function CurrentLink({ href, className, children }: { href: string; className?: string; children: ReactNode }) {
  const current = linkCurrent(usePathname(), href);
  return (
    <Link href={href} className={className} aria-current={current}>
      {children}
    </Link>
  );
}

/** The "ענפים" summary, marked while an industry page is open (its link inside carries `aria-current`). */
export function IndustriesSummary({ children }: { children: ReactNode }) {
  return <summary data-current={onIndustryPage(usePathname()) ? "true" : undefined}>{children}</summary>;
}

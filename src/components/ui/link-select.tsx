"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";

import { Select } from "@/components/ui/field";
import { cn } from "@/lib/cn";

import type { TabItem } from "./tabs";

/**
 * Issue #30: a row of filter tabs drawn as one select (the conversations' status and channel). The same choices as the
 * tabs (TabItem: a link each); choosing one opens its link, so the address, the back button and a shared link work as
 * with the tabs. `label` names it for screen readers (the tabs' own name).
 */
export function LinkSelect({ items, label, className }: { items: TabItem[]; label: string; className?: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const current = items.find((item) => item.current)?.href ?? items[0]?.href ?? "";
  return (
    <Select
      aria-label={label}
      controlSize="sm"
      value={current}
      aria-busy={pending || undefined}
      onChange={(event) => {
        const href = event.target.value;
        startTransition(() => router.push(href));
      }}
      className={cn("w-auto min-w-36", className)}
    >
      {items.map((item) => (
        <option key={item.href} value={item.href}>
          {item.label}
        </option>
      ))}
    </Select>
  );
}

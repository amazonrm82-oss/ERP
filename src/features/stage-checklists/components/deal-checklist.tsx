"use client";

import { useOptimistic, useState, useTransition } from "react";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { FormError } from "@/components/ui/feedback";
import { cn } from "@/lib/cn";

import { toggleCheckAction } from "../actions";
import { checklistProgress, type ChecklistItem } from "../move";

/** PLB-01: the deal's current stage checklist on the deal card. The required items are asked again when the deal moves on. */
export function DealChecklistCard({ orgId, dealId, stageName, items, ticked, canEdit }: { orgId: string; dealId: string; stageName: string; items: ChecklistItem[]; ticked: string[]; canEdit: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [shown, setShown] = useOptimistic(ticked, (current: string[], change: { id: string; done: boolean }) =>
    change.done ? [...new Set([...current, change.id])] : current.filter((id) => id !== change.id),
  );
  const set = new Set(shown);
  const progress = checklistProgress(items, set);

  const toggle = (item: ChecklistItem, done: boolean) => {
    setError(null);
    startTransition(async () => {
      setShown({ id: item.id, done });
      const result = await toggleCheckAction(orgId, dealId, item.id, done);
      if (!result.ok) setError(result.message);
    });
  };

  return (
    <Card aria-labelledby="deal-checklist-title">
      <CardHeader id="deal-checklist-title" title={progress ? `לפני שעוברים שלב (${progress.text})` : "לפני שעוברים שלב"} />
      <CardBody className="space-y-2">
        <p className="text-sm text-ink-soft">רשימת התיוג של השלב &quot;{stageName}&quot;. פריטי חובה שלא סומנו יתבקשו במעבר לשלב הבא.</p>
        <ul className="space-y-1.5">
          {items.map((item) => (
            <li key={item.id}>
              <label className="flex items-start gap-2 text-md">
                <input
                  type="checkbox"
                  checked={set.has(item.id)}
                  disabled={!canEdit || pending}
                  onChange={(event) => toggle(item, event.target.checked)}
                  className="mt-1 size-4 shrink-0 accent-accent"
                />
                <span className={cn("break-words", set.has(item.id) && "text-ink-soft line-through")}>
                  {item.label}
                  {item.isRequired ? <span className="text-ink-soft"> (חובה)</span> : null}
                </span>
              </label>
            </li>
          ))}
        </ul>
        <FormError message={error} />
      </CardBody>
    </Card>
  );
}

"use client";

import Link from "next/link";
import { useState, useTransition, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { FormError } from "@/components/ui/feedback";
import { ReorderButtons } from "@/components/ui/reorder-buttons";
import { cn } from "@/lib/cn";

import { removeWidgetAction, reorderWidgetsAction, setWidgetWidthAction } from "../actions";
import { moveItem } from "../order";

// footer: the card's own export buttons (owner (861) א), drawn on the server
export type GridItem = { id: string; name: string; width: 1 | 2; href: string | null; body: ReactNode; footer?: ReactNode };

type Props = { orgId: string; dashboardId: string; items: GridItem[]; canEdit: boolean };

/**
 * RPT-05: the dashboard's widgets in a grid (one column on a phone, two from lg; a full-row widget spans both).
 * Owners and admins arrange them by dragging on a computer, or with the up / down buttons (keyboard, screen reader,
 * 360px); every change is saved at once with the user's session.
 */
export function DashboardGrid({ orgId, dashboardId, items, canEdit }: Props) {
  const [order, setOrder] = useState(items.map((i) => i.id));
  const [dragging, setDragging] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const byId = new Map(items.map((i) => [i.id, i]));
  // a widget added or removed on the server since this list was drawn
  const ids = items.map((i) => i.id);
  const shown = order.filter((id) => byId.has(id)).concat(ids.filter((id) => !order.includes(id)));

  function save(next: string[]) {
    const before = shown;
    setOrder(next);
    setError(null);
    startTransition(async () => {
      const result = await reorderWidgetsAction(orgId, dashboardId, next);
      if (!result.ok) {
        setOrder(before);
        setError(result.message);
      }
    });
  }

  function setWidth(id: string, width: 1 | 2) {
    setError(null);
    startTransition(async () => {
      const result = await setWidgetWidthAction(orgId, dashboardId, id, width);
      if (!result.ok) setError(result.message);
    });
  }

  return (
    <div>
      <FormError message={error} className="mb-3" />
      <ul className="grid gap-4 lg:grid-cols-2" aria-busy={pending || undefined}>
        {shown.map((id, index) => {
          const item = byId.get(id) as GridItem;
          return (
            <li
              key={id}
              className={cn("rounded-lg border border-line bg-surface p-4", item.width === 2 && "lg:col-span-2", dragging === id && "opacity-60")}
              draggable={canEdit}
              onDragStart={(e) => {
                setDragging(id);
                e.dataTransfer.effectAllowed = "move";
              }}
              onDragEnd={() => setDragging(null)}
              onDragOver={(e) => {
                if (canEdit && dragging && dragging !== id) e.preventDefault();
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (!dragging || dragging === id) return;
                const from = shown.indexOf(dragging);
                setDragging(null);
                save(moveItem(shown, from, index));
              }}
            >
              <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
                <h2 className="text-md font-semibold">{item.href ? <Link href={item.href} className="hover:underline">{item.name}</Link> : item.name}</h2>
                {canEdit ? (
                  <span className="flex flex-wrap items-center gap-1">
                    <ReorderButtons name={item.name} first={index === 0} last={index === shown.length - 1} disabled={pending} onMove={(d) => save(moveItem(shown, index, index + d))} />
                    <Button variant="ghost" size="sm" disabled={pending} onClick={() => setWidth(id, item.width === 2 ? 1 : 2)}>
                      {item.width === 2 ? "חצי שורה" : "שורה מלאה"}
                    </Button>
                    <ConfirmButton title={`להסיר את "${item.name}" מהדשבורד?`} description="הדוח עצמו נשאר שמור." confirmLabel="הסרה" action={() => removeWidgetAction(orgId, dashboardId, id)}>
                      הסרה
                    </ConfirmButton>
                  </span>
                ) : null}
              </div>
              {item.body}
              {item.footer ? <div className="mt-3 border-t border-line pt-3">{item.footer}</div> : null}
            </li>
          );
        })}
      </ul>
      {canEdit && shown.length > 1 ? <p className="mt-3 text-sm text-ink-soft max-lg:hidden">אפשר לגרור דוח למקום אחר, או להזיז אותו בחיצים.</p> : null}
    </div>
  );
}

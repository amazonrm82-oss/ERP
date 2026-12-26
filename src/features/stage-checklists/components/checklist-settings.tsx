"use client";

import { useActionState, useTransition, useState } from "react";

import { ActionButton } from "@/components/action-button";
import { Badge } from "@/components/ui/badge";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { Checkbox, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { createItemAction, deleteItemAction, setItemRequiredAction } from "../actions";
import { CHECKLIST_ITEM_MAX, CHECKLIST_LABEL_MAX, type ChecklistItem } from "../move";

/** PLB-01: one stage's checklist on the settings page: its items, and (owners and admins) adding, marking and removing. */
export function StageChecklistEditor({ orgId, stageId, stageName, items, editable }: { orgId: string; stageId: string; stageName: string; items: ChecklistItem[]; editable: boolean }) {
  const [state, formAction] = useActionState<FormState, FormData>(createItemAction.bind(null, orgId, stageId), null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const failure = state && !state.ok ? state : null;

  const toggleRequired = (item: ChecklistItem, required: boolean) => {
    setError(null);
    startTransition(async () => {
      const result = await setItemRequiredAction(orgId, item.id, required);
      if (!result.ok) setError(result.message);
    });
  };

  return (
    <div className="space-y-3">
      {items.length > 0 ? (
        <ul className="space-y-2" aria-label={`רשימת התיוג של ${stageName}`}>
          {items.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line px-3 py-2">
              <span className="min-w-0 flex-1 break-words text-md">
                {item.label} {item.isRequired ? <Badge tone="accent">חובה</Badge> : <Badge>רשות</Badge>}
              </span>
              {editable ? (
                <span className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-1.5 text-sm text-ink-soft">
                    <input
                      type="checkbox"
                      className="size-4 accent-accent"
                      checked={item.isRequired}
                      disabled={pending}
                      onChange={(event) => toggleRequired(item, event.target.checked)}
                    />
                    חובה לפני מעבר שלב
                    <span className="sr-only">: {item.label}</span>
                  </label>
                  <ActionButton
                    action={deleteItemAction.bind(null, orgId, item.id)}
                    pendingText="מוחקים…"
                    variant="danger-ghost"
                    confirm={`למחוק את "${item.label}" מרשימת התיוג של ${stageName}? הסימונים בעסקאות יימחקו איתו.`}
                    confirmLabel="מחיקת הפריט"
                    srLabel={item.label}
                  >
                    מחיקה
                  </ActionButton>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-ink-soft">אין פריטים בשלב הזה.</p>
      )}
      <FormError message={error} />
      {editable && items.length < CHECKLIST_ITEM_MAX ? (
        <form action={formAction} className="flex flex-wrap items-end gap-3" noValidate aria-label={`פריט חדש בשלב ${stageName}`}>
          <TextField
            label="מה צריך לקרות"
            name="label"
            required
            maxLength={CHECKLIST_LABEL_MAX}
            autoComplete="off"
            defaultValue={failure?.values?.label}
            error={failure?.fieldErrors?.label}
            className="min-w-0 flex-1 basis-60"
          />
          <Checkbox label="חובה לפני מעבר שלב" name="is_required" defaultChecked />
          <SubmitButton size="sm" pendingText="מוסיפים…">
            הוספה
          </SubmitButton>
          <FormError message={failure && !failure.fieldErrors ? failure.message : null} className="basis-full" />
          <FormNotice message={state?.ok ? (state.message ?? null) : null} className="basis-full" />
        </form>
      ) : null}
    </div>
  );
}

"use client";

import { useActionState, useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";
import { submitWith } from "@/lib/use-submit";

import { addServiceCallTypeAction, deleteServiceCallTypeAction, updateServiceCallTypeAction } from "../call-actions";
import { SERVICE_CALL_TYPE_NAME_MAX } from "../model";

type Item = { id: string; name: string; is_active: boolean };

/** FSM-02: the types of service calls (owners and admins). A type a call uses is switched off, not removed. */
export function ServiceCallTypes({ orgId, items, canEdit }: { orgId: string; items: Item[]; canEdit: boolean }) {
  const [state, formAction, adding] = useActionState<FormState, FormData>(addServiceCallTypeAction.bind(null, orgId), null);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const failed = state && !state.ok ? state : null;
  const run = (job: () => Promise<{ ok: boolean; message?: string }>) =>
    startTransition(async () => {
      setError(null);
      const result = await job();
      if (!result.ok) setError(result.message ?? null);
    });
  return (
    <div className="space-y-4">
      <ul className="divide-y divide-line">
        {items.map((t) => (
          <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span className={t.is_active ? "text-ink" : "text-ink-soft"}>
              {t.name}
              {t.is_active ? "" : " (כבוי)"}
            </span>
            {canEdit ? (
              <span className="flex gap-2">
                <Button size="sm" variant="secondary" disabled={pending} onClick={() => run(() => updateServiceCallTypeAction(orgId, t.id, { is_active: !t.is_active }))}>
                  {t.is_active ? "כיבוי" : "הפעלה"}
                </Button>
                <Button size="sm" variant="danger-ghost" disabled={pending} onClick={() => run(() => deleteServiceCallTypeAction(orgId, t.id))}>
                  מחיקה
                </Button>
              </span>
            ) : null}
          </li>
        ))}
      </ul>
      <FormError message={error} />
      {canEdit ? (
        <form onSubmit={submitWith(formAction)} className="flex flex-wrap items-end gap-2" noValidate>
          <TextField label="סוג חדש" name="name" maxLength={SERVICE_CALL_TYPE_NAME_MAX} autoComplete="off" defaultValue={failed?.values?.name ?? ""} error={failed?.fieldErrors?.name} />
          <SubmitButton pending={adding} pendingText="מוסיפים…">
            הוספה
          </SubmitButton>
        </form>
      ) : null}
      {failed && !failed.fieldErrors ? <FormError message={failed.message} /> : null}
      <FormNotice message={state?.ok ? (state.message ?? null) : null} />
    </div>
  );
}

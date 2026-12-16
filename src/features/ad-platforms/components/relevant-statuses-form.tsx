"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { setAdRelevantStatusesAction } from "../actions";

/** Owner (793) ג: the lead statuses the ad report counts as a relevant lead; none ticked = the default rule. */
export function RelevantStatusesForm({ orgId, statuses, chosen }: { orgId: string; statuses: { id: string; name: string }[]; chosen: string[] }) {
  const [state, formAction] = useActionState<FormState, FormData>(setAdRelevantStatusesAction.bind(null, orgId), null);
  const picked = new Set(chosen);
  return (
    <form action={formAction} className="space-y-3">
      <FormError message={state && !state.ok ? state.message : null} />
      <FormNotice message={state?.ok ? (state.message ?? null) : null} />
      <fieldset className="space-y-1">
        <legend className="mb-1.5 text-sm font-medium">סטטוסים שנחשבים ליד רלוונטי</legend>
        <p className="text-sm text-ink-soft">לידים שהומרו נספרים רק אם מסמנים גם את סטטוס ההמרה.</p>
        {statuses.length === 0 ? <p className="text-sm text-ink-soft">אין סטטוסים לבחירה.</p> : null}
        {statuses.map((status) => (
          <label key={status.id} className="flex min-h-9 items-center gap-2 text-md">
            <input type="checkbox" name="status_id" value={status.id} defaultChecked={picked.has(status.id)} className="size-4.5 accent-accent" />
            {status.name}
          </label>
        ))}
      </fieldset>
      <SubmitButton variant="secondary" pendingText="שומרים…">
        שמירה
      </SubmitButton>
    </form>
  );
}

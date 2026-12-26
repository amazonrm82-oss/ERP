"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { TICKET_PRIORITY_LABELS, targetText, type TicketPriority } from "../model";
import { saveTicketTargetAction } from "../target-actions";

type Target = { priority: TicketPriority; responseMinutes: number | null; resolveMinutes: number | null };

const hours = (minutes: number | null) => (minutes === null ? "" : String(Math.round((minutes / 60) * 100) / 100));

function TargetForm({ orgId, target, editable }: { orgId: string; target: Target; editable: boolean }) {
  const [state, formAction] = useActionState<FormState, FormData>(saveTicketTargetAction.bind(null, orgId, target.priority), null);
  const failed = state && !state.ok ? state : null;
  if (!editable) {
    return (
      <li className="py-3 text-sm">
        <span className="font-medium text-ink">{TICKET_PRIORITY_LABELS[target.priority]}</span>
        {`: מענה ראשון ${targetText(target.responseMinutes)}, פתרון ${targetText(target.resolveMinutes)}`}
      </li>
    );
  }
  return (
    <li className="py-3">
      <form action={formAction} className="space-y-2" noValidate>
        <p className="font-medium text-ink">{`עדיפות ${TICKET_PRIORITY_LABELS[target.priority]}`}</p>
        <div className="flex flex-wrap items-end gap-2">
          <TextField
            label="מענה ראשון (שעות עבודה)"
            name="response_hours"
            inputMode="decimal"
            defaultValue={failed?.values?.response_hours ?? hours(target.responseMinutes)}
            error={failed?.fieldErrors?.response_hours}
            className="w-44"
          />
          <TextField
            label="פתרון (שעות עבודה)"
            name="resolve_hours"
            inputMode="decimal"
            defaultValue={failed?.values?.resolve_hours ?? hours(target.resolveMinutes)}
            error={failed?.fieldErrors?.resolve_hours}
            className="w-44"
          />
          <SubmitButton size="sm">שמירה</SubmitButton>
        </div>
        <FormError message={failed?.message ?? null} />
        <FormNotice message={state?.ok ? (state.message ?? null) : null} />
      </form>
    </li>
  );
}

/** TKT-03: the response and resolution targets per priority, in the business's working hours (empty = no target). */
export function TicketTargets({ orgId, targets, editable }: { orgId: string; targets: Target[]; editable: boolean }) {
  return (
    <ul className="divide-y divide-line">
      {targets.map((t) => (
        <TargetForm key={t.priority} orgId={orgId} target={t} editable={editable} />
      ))}
    </ul>
  );
}

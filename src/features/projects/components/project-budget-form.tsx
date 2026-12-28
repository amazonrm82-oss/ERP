"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";
import { submitWith } from "@/lib/use-submit";

import { updateProjectBudgetAction } from "../actions";

type Props = {
  orgId: string;
  projectId: string;
  // the stored values as the form shows them (hours, shekels), "" when empty
  budgetHours: string;
  budgetAmount: string;
  hourlyRate: string;
};

/** PRJ-06: the project's budget in hours and money (before VAT), and its price for an hour. */
export function ProjectBudgetForm({ orgId, projectId, budgetHours, budgetAmount, hourlyRate }: Props) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(updateProjectBudgetAction.bind(null, orgId, projectId), null);
  const failure = state && !state.ok ? state : null;
  const errors = failure?.fieldErrors ?? {};
  const values = failure?.values;
  return (
    <form onSubmit={submitWith(formAction)} className="space-y-3" noValidate>
      <FormNotice message={state?.ok ? (state.message ?? "נשמר.") : null} />
      {failure && Object.keys(errors).length === 0 ? <FormError message={failure.message} /> : null}
      <div className="grid gap-3 sm:grid-cols-3">
        <TextField label="תקציב שעות" name="budget_hours" inputMode="decimal" dir="ltr" defaultValue={values?.budget_hours ?? budgetHours} error={errors.budget_hours} />
        <TextField label='תקציב (₪, לפני מע"מ)' name="budget_amount" inputMode="decimal" dir="ltr" defaultValue={values?.budget_amount ?? budgetAmount} error={errors.budget_amount} />
        <TextField label="מחיר לשעה (₪)" name="hourly_rate" inputMode="decimal" dir="ltr" defaultValue={values?.hourly_rate ?? hourlyRate} error={errors.hourly_rate} />
      </div>
      <SubmitButton pending={pending} variant="secondary">
        שמירת התקציב
      </SubmitButton>
    </form>
  );
}

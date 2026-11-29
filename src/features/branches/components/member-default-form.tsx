"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { SelectField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { setMemberDefaultBranchAction } from "../actions";
import { branchChoices, type BranchOption } from "../model";

/** BRN-01: the branch a member's new leads, deals, meetings and documents start with. */
export function MemberDefaultForm({
  orgId,
  userId,
  name,
  value,
  options,
}: {
  orgId: string;
  userId: string;
  name: string;
  value: string;
  options: readonly BranchOption[];
}) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(setMemberDefaultBranchAction.bind(null, orgId, userId), null);
  return (
    <form action={formAction} className="flex flex-wrap items-end gap-3" noValidate>
      <SelectField label={name} name="branch_id" defaultValue={value} className="min-w-0 flex-1 sm:max-w-xs">
        <option value="">בלי סניף</option>
        {branchChoices(options, value || null).map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.label}
          </option>
        ))}
      </SelectField>
      <SubmitButton pending={pending} pendingText="שומרים…" variant="secondary">
        שמירה
      </SubmitButton>
      <div className="w-full">
        {state && !state.ok ? <FormError message={state.message} /> : null}
        <FormNotice message={state?.ok ? (state.message ?? null) : null} />
      </div>
    </form>
  );
}

"use client";

import { useActionState } from "react";

import { FormError } from "@/components/ui/feedback";
import { SelectField, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import { ROLE_LABELS } from "@/features/shell/labels";
import type { FormState } from "@/lib/action-result";
import { submitWith } from "@/lib/use-submit";

import { createCustomRoleAction } from "../actions";
import { BASE_ROLES, CUSTOM_ROLE_NAME_MAX } from "../matrix";

/** PRM-03: a new custom role, cloned from a built-in role; the matrix is edited on its own page. */
export function NewRoleForm({ orgId }: { orgId: string }) {
  const [state, dispatch, pending] = useActionState<FormState, FormData>(createCustomRoleAction.bind(null, orgId), null);
  const failure = state && !state.ok ? state : null;
  return (
    <form onSubmit={submitWith(dispatch)} className="grid gap-3 sm:grid-cols-[1fr_12rem_auto] sm:items-end" noValidate>
      <TextField label="שם התפקיד" name="name" maxLength={CUSTOM_ROLE_NAME_MAX} required error={failure?.fieldErrors?.name} />
      <SelectField label="משכפלים מ" name="base_role" defaultValue="member">
        {BASE_ROLES.map((role) => (
          <option key={role} value={role}>
            {ROLE_LABELS[role]}
          </option>
        ))}
      </SelectField>
      <SubmitButton pending={pending} pendingText="יוצרים…">
        יצירה
      </SubmitButton>
      <FormError message={failure?.fieldErrors?.name ? null : failure?.message} className="sm:col-span-3" />
    </form>
  );
}

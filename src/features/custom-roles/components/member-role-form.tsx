"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { SelectField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";
import { submitWith } from "@/lib/use-submit";

import { setMemberCustomRoleAction } from "../actions";

type Props = { orgId: string; userId: string; current: string | null; options: { id: string; name: string }[]; canEdit: boolean };

/** PRM-03: the custom role of one member (only roles cloned from the member's own role are offered). */
export function MemberRoleForm({ orgId, userId, current, options, canEdit }: Props) {
  const [state, dispatch, pending] = useActionState<FormState, FormData>(setMemberCustomRoleAction.bind(null, orgId, userId), null);
  return (
    <form onSubmit={submitWith(dispatch)} className="space-y-3" noValidate>
      <fieldset className="space-y-3" disabled={!canEdit}>
        <SelectField label="תפקיד מותאם" name="custom_role_id" defaultValue={current ?? ""}>
          <option value="">בלי (התפקיד המובנה כמו שהוא)</option>
          {options.map((role) => (
            <option key={role.id} value={role.id}>
              {role.name}
            </option>
          ))}
        </SelectField>
        <FormError message={state && !state.ok ? state.message : null} />
        <FormNotice message={state?.ok ? state.message : null} />
        {canEdit ? (
          <SubmitButton pending={pending} pendingText="שומרים…">
            שמירה
          </SubmitButton>
        ) : null}
      </fieldset>
    </form>
  );
}

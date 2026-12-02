"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { SelectField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import { ROLE_LABELS } from "@/features/shell/labels";
import type { FormState } from "@/lib/action-result";
import { submitWith } from "@/lib/use-submit";

import { addPipelineAccessAction } from "../actions";
import { ACCESS_LEVEL_LABELS, ACCESS_LEVELS, ACCESS_ROLES } from "../model";

type Props = {
  orgId: string;
  pipelines: { id: string; name: string }[];
  customRoles: { id: string; name: string }[];
  members: { userId: string; name: string }[];
};

/** PRM-04: a new rule: a sales process, who (a role, a custom role or one person) and what (view, or view and edit). */
export function PipelineAccessForm({ orgId, pipelines, customRoles, members }: Props) {
  const [state, dispatch, pending] = useActionState<FormState, FormData>(addPipelineAccessAction.bind(null, orgId), null);
  return (
    <form onSubmit={submitWith(dispatch)} className="grid gap-3 sm:grid-cols-3 sm:items-end" noValidate>
      <SelectField label="תהליך מכירה" name="pipeline_id" required>
        {pipelines.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </SelectField>
      <SelectField label="למי" name="subject" required>
        <optgroup label="תפקיד">
          {ACCESS_ROLES.map((role) => (
            <option key={role} value={`role:${role}`}>
              {ROLE_LABELS[role]}
            </option>
          ))}
        </optgroup>
        {customRoles.length > 0 ? (
          <optgroup label="תפקיד מותאם">
            {customRoles.map((role) => (
              <option key={role.id} value={`custom:${role.id}`}>
                {role.name}
              </option>
            ))}
          </optgroup>
        ) : null}
        <optgroup label="משתמש">
          {members.map((member) => (
            <option key={member.userId} value={`user:${member.userId}`}>
              {member.name}
            </option>
          ))}
        </optgroup>
      </SelectField>
      <SelectField label="מה מותר" name="level" defaultValue="edit">
        {ACCESS_LEVELS.map((level) => (
          <option key={level} value={level}>
            {ACCESS_LEVEL_LABELS[level]}
          </option>
        ))}
      </SelectField>
      <div className="sm:col-span-3">
        <SubmitButton pending={pending} pendingText="מוסיפים…">
          הוספת כלל
        </SubmitButton>
      </div>
      <FormError message={state && !state.ok ? state.message : null} className="sm:col-span-3" />
      <FormNotice message={state?.ok ? state.message : null} className="sm:col-span-3" />
    </form>
  );
}

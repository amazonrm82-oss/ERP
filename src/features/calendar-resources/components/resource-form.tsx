"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { SelectField, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";
import { submitWith } from "@/lib/use-submit";

import { addCalendarResourceAction, updateCalendarResourceAction } from "../actions";
import { RESOURCE_KIND_LABELS, RESOURCE_KINDS, RESOURCE_NAME_MAX, type CalendarResource } from "../model";

type Props = {
  orgId: string;
  // the resource being edited; none = a new one
  resource?: CalendarResource;
};

/** CAL-17: a room or a piece of equipment: its name and kind. */
export function ResourceForm({ orgId, resource }: Props) {
  const action = resource ? updateCalendarResourceAction.bind(null, orgId, resource.id) : addCalendarResourceAction.bind(null, orgId);
  const [state, formAction, pending] = useActionState<FormState, FormData>(action, null);
  const failure = state && !state.ok ? state : null;
  const errors = failure?.fieldErrors ?? {};
  const values = failure?.values;
  return (
    <form onSubmit={submitWith(formAction)} className="space-y-4" noValidate>
      <FormNotice message={state?.ok ? (resource ? "המשאב נשמר." : "המשאב נוסף.") : null} />
      {failure && Object.keys(errors).length === 0 ? <FormError message={failure.message} /> : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label="שם"
          name="name"
          required
          maxLength={RESOURCE_NAME_MAX}
          placeholder="למשל: חדר טיפולים 1"
          defaultValue={values?.name ?? resource?.name ?? ""}
          error={errors.name}
        />
        <SelectField label="סוג" name="kind" defaultValue={values?.kind ?? resource?.kind ?? "room"}>
          {RESOURCE_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {RESOURCE_KIND_LABELS[kind]}
            </option>
          ))}
        </SelectField>
      </div>
      <SubmitButton pending={pending} pendingText="שומרים…">
        {resource ? "שמירה" : "הוספה"}
      </SubmitButton>
    </form>
  );
}

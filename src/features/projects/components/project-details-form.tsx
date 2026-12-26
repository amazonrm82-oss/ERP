"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { SelectField, TextField, TextareaField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";
import { submitWith } from "@/lib/use-submit";

import { updateProjectAction } from "../actions";
import { PROJECT_DESCRIPTION_MAX, PROJECT_NAME_MAX, type Project } from "../model";

type Props = { orgId: string; project: Project; members: Array<{ userId: string; name: string }> };

/** PRJ-02: the project's name, dates, owner and description. */
export function ProjectDetailsForm({ orgId, project, members }: Props) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(updateProjectAction.bind(null, orgId, project.id), null);
  const failure = state && !state.ok ? state : null;
  const errors = failure?.fieldErrors ?? {};
  const values = failure?.values;
  const owner = values?.owner_id ?? project.ownerId ?? "";
  const listed = members.some((member) => member.userId === owner);
  return (
    <form onSubmit={submitWith(formAction)} className="space-y-4" noValidate>
      <FormNotice message={state?.ok ? (state.message ?? "נשמר.") : null} />
      {failure && Object.keys(errors).length === 0 ? <FormError message={failure.message} /> : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="שם הפרויקט" name="name" required maxLength={PROJECT_NAME_MAX} defaultValue={values?.name ?? project.name} error={errors.name} className="sm:col-span-2" />
        <TextField label="יום התחלה" name="start_date" type="date" required defaultValue={values?.start_date ?? project.startDate} error={errors.start_date} />
        <TextField label="תאריך יעד" name="due_date" type="date" defaultValue={values?.due_date ?? project.dueDate ?? ""} error={errors.due_date} />
        <SelectField label="אחראי" name="owner_id" defaultValue={owner} error={errors.owner_id}>
          <option value="">בלי אחראי</option>
          {owner !== "" && !listed ? <option value={owner}>משתמש שאינו פעיל</option> : null}
          {members.map((member) => (
            <option key={member.userId} value={member.userId}>
              {member.name}
            </option>
          ))}
        </SelectField>
      </div>
      <TextareaField label="תיאור" name="description" rows={4} maxLength={PROJECT_DESCRIPTION_MAX} defaultValue={values?.description ?? project.description ?? ""} error={errors.description} />
      <SubmitButton pending={pending}>שמירה</SubmitButton>
    </form>
  );
}

"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { Checkbox, SelectField, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";
import { submitWith } from "@/lib/use-submit";

import { TIME_DESCRIPTION_MAX } from "../model";
import { addTimeEntryAction } from "../time-actions";

type Props = {
  orgId: string;
  today: string;
  // a fixed project (on its card), or a choice of projects
  projectId?: string;
  projects?: Array<{ id: string; name: string }>;
};

/** PRJ-04: hours typed by hand: project, date, duration, description and the billable mark. */
export function TimeEntryForm({ orgId, today, projectId, projects = [] }: Props) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(addTimeEntryAction.bind(null, orgId), null);
  const failure = state && !state.ok ? state : null;
  const errors = failure?.fieldErrors ?? {};
  const values = failure?.values;
  return (
    <form key={state?.ok ? "sent" : "form"} onSubmit={submitWith(formAction)} className="space-y-3" noValidate>
      <FormNotice message={state?.ok ? (state.message ?? null) : null} />
      {failure && Object.keys(errors).length === 0 ? <FormError message={failure.message} /> : null}
      <div className="grid gap-3 sm:grid-cols-3">
        {projectId ? (
          <input type="hidden" name="project_id" value={projectId} />
        ) : (
          <SelectField label="פרויקט" name="project_id" required defaultValue={values?.project_id ?? ""} error={errors.project_id}>
            <option value="">בחרו פרויקט</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </SelectField>
        )}
        <TextField label="תאריך" name="entry_date" type="date" required defaultValue={values?.entry_date ?? today} error={errors.entry_date} />
        <TextField label="משך (שעות:דקות)" name="duration" required dir="ltr" placeholder="1:30" defaultValue={values?.duration ?? ""} error={errors.duration} />
      </div>
      <TextField label="תיאור" name="description" maxLength={TIME_DESCRIPTION_MAX} defaultValue={values?.description ?? ""} error={errors.description} />
      <Checkbox name="billable" label="לחיוב" defaultChecked={values ? values.billable === "on" : false} />
      <SubmitButton pending={pending} variant="secondary">
        רישום שעות
      </SubmitButton>
    </form>
  );
}

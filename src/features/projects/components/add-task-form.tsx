"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { SelectField, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";
import { submitWith } from "@/lib/use-submit";

import { addProjectTaskAction } from "../actions";

/** PRJ-02: a task added to the project from its card (linked to the project's deal and customer). */
export function AddTaskForm({
  orgId,
  projectId,
  members,
  currentUserId,
}: {
  orgId: string;
  projectId: string;
  members: { userId: string; name: string }[];
  currentUserId: string;
}) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(addProjectTaskAction.bind(null, orgId, projectId), null);
  const failure = state && !state.ok ? state : null;
  const errors = failure?.fieldErrors ?? {};
  const owner = failure?.values?.owner_id ?? (members.some((member) => member.userId === currentUserId) ? currentUserId : (members[0]?.userId ?? ""));
  return (
    <form key={state?.ok ? "sent" : "form"} onSubmit={submitWith(formAction)} className="space-y-3" noValidate>
      <FormNotice message={state?.ok ? (state.message ?? null) : null} />
      {failure && Object.keys(errors).length === 0 ? <FormError message={failure.message} /> : null}
      <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
        <TextField label="משימה חדשה" name="title" maxLength={200} defaultValue={failure?.values?.title ?? ""} error={errors.title} />
        <TextField label="תאריך" name="due_date" type="date" defaultValue={failure?.values?.due_date ?? ""} error={errors.due_date} />
      </div>
      <SelectField label="אחראי למשימה" name="owner_id" defaultValue={owner} error={errors.owner_id}>
        {members.map((member) => (
          <option key={member.userId} value={member.userId}>
            {member.name}
          </option>
        ))}
      </SelectField>
      <SubmitButton pending={pending} pendingText="מוסיפים…" variant="secondary">
        הוספת משימה
      </SubmitButton>
    </form>
  );
}

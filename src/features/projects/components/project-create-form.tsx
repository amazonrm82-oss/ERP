"use client";

import { useActionState } from "react";

import { FormError } from "@/components/ui/feedback";
import { SelectField, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";
import { submitWith } from "@/lib/use-submit";

import { createProjectAction } from "../actions";
import { PROJECT_NAME_MAX } from "../model";

type Props = {
  orgId: string;
  // won deals the person reads
  deals: Array<{ id: string; name: string }>;
  templates: Array<{ id: string; name: string }>;
  dealId?: string;
  defaultTemplateId?: string;
  today: string;
};

/** PRJ-01: a new project, from a won deal (its name, customer, owner and team) or on its own, from a template or empty. */
export function ProjectCreateForm({ orgId, deals, templates, dealId, defaultTemplateId, today }: Props) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(createProjectAction.bind(null, orgId), null);
  const failure = state && !state.ok ? state : null;
  const errors = failure?.fieldErrors ?? {};
  const values = failure?.values;
  return (
    <form onSubmit={submitWith(formAction)} className="space-y-4" noValidate>
      {failure && Object.keys(errors).length === 0 ? <FormError message={failure.message} /> : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField label="עסקה שנסגרה" name="deal_id" defaultValue={values?.deal_id ?? dealId ?? ""} error={errors.deal_id} hint="הלקוח, האחראי והצוות נלקחים מהעסקה.">
          <option value="">בלי עסקה</option>
          {deals.map((deal) => (
            <option key={deal.id} value={deal.id}>
              {deal.name}
            </option>
          ))}
        </SelectField>
        <TextField label="שם הפרויקט" name="name" maxLength={PROJECT_NAME_MAX} defaultValue={values?.name ?? ""} error={errors.name} hint="בלי שם, הפרויקט נקרא כמו העסקה." />
        <SelectField label="תבנית" name="template_id" defaultValue={values?.template_id ?? defaultTemplateId ?? ""} error={errors.template_id} hint="המשימות של התבנית נוצרות עם תאריכים לפי יום ההתחלה.">
          <option value="">בלי תבנית</option>
          {templates.map((template) => (
            <option key={template.id} value={template.id}>
              {template.name}
            </option>
          ))}
        </SelectField>
        <TextField label="יום התחלה" name="start_date" type="date" defaultValue={values?.start_date ?? today} error={errors.start_date} />
      </div>
      <SubmitButton pending={pending} pendingText="פותחים…">
        פתיחת פרויקט
      </SubmitButton>
    </form>
  );
}

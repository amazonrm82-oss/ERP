"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { Checkbox, SelectField, TextField, TextareaField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";
import { submitWith } from "@/lib/use-submit";

import { addTemplateAction, updateTemplateAction } from "../actions";
import { TEMPLATE_NAME_MAX, templateTasksText, type ProjectTemplate } from "../model";

type Props = {
  orgId: string;
  template?: ProjectTemplate;
  stages: Array<{ id: string; name: string }>;
  pipelines: Array<{ id: string; name: string }>;
};

/** PRJ-01: a project template: start stage, due date in days, the tasks with relative days, and automatic opening. */
export function TemplateForm({ orgId, template, stages, pipelines }: Props) {
  const action = template ? updateTemplateAction.bind(null, orgId, template.id) : addTemplateAction.bind(null, orgId);
  const [state, formAction, pending] = useActionState<FormState, FormData>(action, null);
  const failure = state && !state.ok ? state : null;
  const errors = failure?.fieldErrors ?? {};
  const values = failure?.values;
  return (
    <form key={!template && state?.ok ? "sent" : "form"} onSubmit={submitWith(formAction)} className="space-y-4" noValidate>
      <FormNotice message={state?.ok ? (template ? "התבנית נשמרה." : "התבנית נוספה.") : null} />
      {failure && Object.keys(errors).length === 0 ? <FormError message={failure.message} /> : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="שם התבנית" name="name" required maxLength={TEMPLATE_NAME_MAX} defaultValue={values?.name ?? template?.name ?? ""} error={errors.name} />
        <SelectField label="שלב התחלה" name="stage_id" defaultValue={values?.stage_id ?? template?.stageId ?? ""} error={errors.stage_id}>
          <option value="">השלב הפתוח הראשון</option>
          {stages.map((stage) => (
            <option key={stage.id} value={stage.id}>
              {stage.name}
            </option>
          ))}
        </SelectField>
        <TextField
          label="תאריך יעד, ימים מההתחלה"
          name="due_days"
          inputMode="numeric"
          dir="ltr"
          defaultValue={values?.due_days ?? (template?.dueDays ?? "").toString()}
          error={errors.due_days}
          hint="ריק = בלי תאריך יעד."
        />
        <TextField label="תיאור" name="description" maxLength={1000} defaultValue={values?.description ?? template?.description ?? ""} error={errors.description} />
      </div>
      <TextareaField
        label="משימות"
        name="tasks"
        rows={6}
        defaultValue={values?.tasks ?? templateTasksText(template?.tasks ?? [])}
        error={errors.tasks}
        hint='שורה לכל משימה: ימים מיום ההתחלה | שם המשימה | "שיחה" או "פגישה" (לא חובה). למשל: 3 | הזמנת חומרים. יום שאינו יום עבודה עובר ליום העבודה הבא. המשימה הולכת לאחראי על הפרויקט.'
      />
      <fieldset className="space-y-3 rounded-md border border-line p-3">
        <legend className="px-1 text-sm font-medium text-ink">פתיחה אוטומטית</legend>
        <Checkbox
          name="auto_on_won"
          label="לפתוח פרויקט מהתבנית כשעסקה נסגרת בהצלחה"
          hint="רק כשמודול הפרויקטים פעיל, ורק אם לעסקה אין עדיין פרויקט."
          defaultChecked={values ? values.auto_on_won === "on" : (template?.autoOnWon ?? false)}
        />
        <SelectField label="רק בתהליך מכירה" name="auto_pipeline_id" defaultValue={values?.auto_pipeline_id ?? template?.autoPipelineId ?? ""} error={errors.auto_pipeline_id}>
          <option value="">כל תהליכי המכירה</option>
          {pipelines.map((pipeline) => (
            <option key={pipeline.id} value={pipeline.id}>
              {pipeline.name}
            </option>
          ))}
        </SelectField>
      </fieldset>
      <SubmitButton pending={pending} variant="secondary">
        {template ? "שמירת התבנית" : "הוספת תבנית"}
      </SubmitButton>
    </form>
  );
}

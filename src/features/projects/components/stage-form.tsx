"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { SelectField, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";
import { submitWith } from "@/lib/use-submit";

import { addStageAction, updateStageAction } from "../actions";
import { STAGE_NAME_MAX, type ProjectStage } from "../model";

export const STAGE_COLOR_LABELS: Record<string, string> = { neutral: "אפור", accent: "כחול", success: "ירוק", warning: "כתום", danger: "אדום" };

/** PRJ-01: a stage of the projects board (owners and admins); a new one joins the business-wide board or a template's own (933 ב). */
export function StageForm({ orgId, stage, templateId = null }: { orgId: string; stage?: ProjectStage; templateId?: string | null }) {
  const action = stage ? updateStageAction.bind(null, orgId, stage.id) : addStageAction.bind(null, orgId);
  const [state, formAction, pending] = useActionState<FormState, FormData>(action, null);
  const failure = state && !state.ok ? state : null;
  const errors = failure?.fieldErrors ?? {};
  const values = failure?.values;
  return (
    <form key={!stage && state?.ok ? "sent" : "form"} onSubmit={submitWith(formAction)} className="space-y-3" noValidate>
      <FormNotice message={state?.ok ? (stage ? "השלב נשמר." : "השלב נוסף.") : null} />
      {failure && Object.keys(errors).length === 0 ? <FormError message={failure.message} /> : null}
      {!stage && templateId ? <input type="hidden" name="template_id" value={templateId} /> : null}
      <div className="grid gap-3 sm:grid-cols-3">
        <TextField label="שם השלב" name="name" required maxLength={STAGE_NAME_MAX} defaultValue={values?.name ?? stage?.name ?? ""} error={errors.name} />
        <SelectField label="סוג" name="kind" defaultValue={values?.kind ?? stage?.kind ?? "open"}>
          <option value="open">פתוח</option>
          <option value="done">הושלם (הפרויקט נסגר)</option>
        </SelectField>
        <SelectField label="צבע" name="color" defaultValue={values?.color ?? stage?.color ?? ""} error={errors.color}>
          <option value="">לפי הסוג</option>
          {Object.entries(STAGE_COLOR_LABELS).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </SelectField>
      </div>
      <SubmitButton pending={pending} variant="secondary">
        {stage ? "שמירת השלב" : "הוספת שלב"}
      </SubmitButton>
    </form>
  );
}

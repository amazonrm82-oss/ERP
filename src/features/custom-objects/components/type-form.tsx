"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { SelectField, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { saveCustomObjectTypeAction } from "../actions";
import { CUSTOM_OBJECT_ICON_LABELS, CUSTOM_OBJECT_ICONS, CUSTOM_OBJECT_NAME_MAX, type CustomObjectType } from "../model";

type Props = { orgId: string; type?: CustomObjectType };

/** FLD-13: a type's names and icon; a new type when `type` is absent. */
export function CustomObjectTypeForm({ orgId, type }: Props) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(saveCustomObjectTypeAction.bind(null, orgId, type?.id ?? null), null);
  const failure = state && !state.ok ? state : null;
  const errors = failure?.fieldErrors ?? {};
  const values = failure?.values;
  return (
    <form action={formAction} className="space-y-4" noValidate>
      {failure && Object.keys(errors).length === 0 ? <FormError message={failure.message} /> : null}
      {state?.ok ? <FormNotice message={state.message} /> : null}
      <div className="grid gap-4 sm:grid-cols-3">
        <TextField
          label="שם ביחיד"
          name="name_singular"
          required
          maxLength={CUSTOM_OBJECT_NAME_MAX}
          defaultValue={values?.name_singular ?? type?.singular ?? ""}
          error={errors.name_singular}
          hint="למשל נכס, פוליסה, קורס או רכב"
        />
        <TextField
          label="שם ברבים"
          name="name_plural"
          required
          maxLength={CUSTOM_OBJECT_NAME_MAX}
          defaultValue={values?.name_plural ?? type?.plural ?? ""}
          error={errors.name_plural}
          hint="כך נקראת הרשימה"
        />
        <SelectField label="סמל" name="icon" defaultValue={values?.icon ?? type?.icon ?? ""} error={errors.icon}>
          <option value="">בלי סמל</option>
          {CUSTOM_OBJECT_ICONS.map((icon) => (
            <option key={icon} value={icon}>
              {CUSTOM_OBJECT_ICON_LABELS[icon]}
            </option>
          ))}
        </SelectField>
      </div>
      <SubmitButton pending={pending} pendingText="שומרים…">
        {type ? "שמירה" : "הוספת סוג"}
      </SubmitButton>
    </form>
  );
}

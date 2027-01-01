"use client";

import { useActionState } from "react";

import { SelectField, TextField } from "@/components/ui/field";
import { FormError } from "@/components/ui/feedback";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { createLandingPageAction } from "../actions";
import { LANDING_TEMPLATES } from "../templates";

/** CMP-06: a new landing page: an internal name and a template; the page starts switched off with the template's draft texts. */
export function NewLandingPageForm({ orgId }: { orgId: string }) {
  const [state, formAction] = useActionState<FormState, FormData>(createLandingPageAction.bind(null, orgId), null);
  const failure = state && !state.ok ? state : null;
  const values = failure?.values;
  const errors = failure?.fieldErrors ?? {};
  return (
    <form action={formAction} className="space-y-4" noValidate>
      <FormError message={failure && !failure.fieldErrors ? failure.message : null} />
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="שם (רק בשבילכם)" name="name" maxLength={80} required defaultValue={values?.name ?? ""} error={errors.name} hint="למשל: קמפיין קיץ, יום פתוח." />
        <SelectField label="תבנית" name="template" defaultValue={values?.template ?? "classic"} error={errors.template}>
          {LANDING_TEMPLATES.map((t) => (
            <option key={t.key} value={t.key}>
              {t.label}: {t.description}
            </option>
          ))}
        </SelectField>
      </div>
      <p className="text-sm text-ink-soft">הדף נוצר כבוי, עם טקסט לדוגמה שכדאי להחליף לפני שמפעילים אותו.</p>
      <SubmitButton>יצירת דף</SubmitButton>
    </form>
  );
}

"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { SelectField, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";
import { submitWith } from "@/lib/use-submit";

import { saveMemberHourlyRateAction } from "../actions";

type Props = { orgId: string; today: string; members: Array<{ userId: string; name: string }> };

/**
 * PRJ-05 (owner (1019) ב): an employee's hourly rate from a day on. Hours logged from that day are billed at it; an employee
 * with no rate is billed at the project's hourly price. Owners and admins only.
 */
export function HourlyRateForm({ orgId, today, members }: Props) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(saveMemberHourlyRateAction.bind(null, orgId), null);
  const failure = state && !state.ok ? state : null;
  const errors = failure?.fieldErrors ?? {};
  const values = failure?.values;
  return (
    <form key={state?.ok ? "sent" : "form"} onSubmit={submitWith(formAction)} className="space-y-3" noValidate>
      <FormNotice message={state?.ok ? "התעריף נשמר." : null} />
      {failure && Object.keys(errors).length === 0 ? <FormError message={failure.message} /> : null}
      <div className="grid gap-3 sm:grid-cols-3">
        <SelectField label="עובד" name="user_id" required defaultValue={values?.user_id ?? ""} error={errors.user_id}>
          <option value="">בחרו עובד</option>
          {members.map((member) => (
            <option key={member.userId} value={member.userId}>
              {member.name}
            </option>
          ))}
        </SelectField>
        <TextField label="תעריף לשעה (₪)" name="rate" inputMode="decimal" dir="ltr" required defaultValue={values?.rate ?? ""} error={errors.rate} />
        <TextField label="בתוקף מתאריך" name="effective_from" type="date" dir="ltr" required defaultValue={values?.effective_from ?? today} error={errors.effective_from} />
      </div>
      <SubmitButton pending={pending} variant="secondary">
        שמירת התעריף
      </SubmitButton>
    </form>
  );
}

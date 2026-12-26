"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { Checkbox, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { saveNpsSettingsAction } from "../actions";
import { NPS_INTERVAL_MAX, NPS_INTERVAL_MIN } from "../nps";

/** RET-03: the survey's switch and how often a customer is due again (owners and admins). */
export function NpsSettingsForm({ orgId, enabled, intervalMonths }: { orgId: string; enabled: boolean; intervalMonths: number }) {
  const [state, formAction] = useActionState<FormState, FormData>(saveNpsSettingsAction.bind(null, orgId), null);
  const failure = state && !state.ok ? state : null;
  return (
    <form action={formAction} className="space-y-4" noValidate>
      <FormError message={failure && !failure.fieldErrors ? failure.message : null} />
      <FormNotice message={state?.ok ? state.message : null} />
      <Checkbox
        name="enabled"
        label="תזכורת חודשית לבעלים ולמנהלי המערכת"
        hint="בתחילת כל חודש: כמה לקוחות (עם עסקה שנסגרה) לא נשאלו בתקופה שבחרתם."
        defaultChecked={failure?.values ? failure.values.enabled === "on" : enabled}
      />
      <TextField
        label={`כל כמה חודשים לשאול שוב (${NPS_INTERVAL_MIN} עד ${NPS_INTERVAL_MAX})`}
        name="interval_months"
        type="number"
        inputMode="numeric"
        dir="ltr"
        min={NPS_INTERVAL_MIN}
        max={NPS_INTERVAL_MAX}
        required
        className="max-w-40"
        defaultValue={failure?.values?.interval_months ?? String(intervalMonths)}
        error={failure?.fieldErrors?.interval_months}
      />
      <SubmitButton pendingText="שומרים…">שמירה</SubmitButton>
    </form>
  );
}

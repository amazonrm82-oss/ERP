"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { SubmitButton } from "@/components/ui/submit-button";
import { HoursFields } from "@/features/work-hours/components/hours-fields";
import type { WorkingHours } from "@/features/profile/working-hours";
import type { FormState } from "@/lib/action-result";
import { submitWith } from "@/lib/use-submit";

import { clearSignInHoursAction, saveSignInHoursAction } from "../actions";

type Props = {
  orgId: string;
  // what the fields start with: the saved hours, or the business's working hours after "copy"
  initial: WorkingHours;
};

/** USR-15: the business's sign-in hours (owners and admins). */
export function SignInHoursForm({ orgId, initial }: Props) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(saveSignInHoursAction.bind(null, orgId), null);
  const failed = state && !state.ok ? state : null;
  return (
    <form onSubmit={submitWith(formAction)} className="space-y-4" noValidate>
      <FormNotice message={state?.ok ? state.message : null} />
      {failed && !failed.fieldErrors?.working_hours ? <FormError message={failed.message} /> : null}
      <HoursFields
        legend="שעות הכניסה למערכת"
        hint="מנהלי צוות, עובדים וצופים נכנסים רק בימים ובשעות שמסומנים כאן, לפי שעון העסק. בעלים ומנהלי מערכת נכנסים תמיד. מי שמחובר כשהשעות נגמרות מנותק בטעינת הדף הבאה."
        initial={initial}
        dayRange={{ start: "08:00", end: "18:00" }}
        error={failed?.fieldErrors?.working_hours}
      />
      <SubmitButton pending={pending} pendingText="שומרים…">
        שמירת שעות הכניסה
      </SubmitButton>
    </form>
  );
}

/** USR-15: remove the restriction (everyone signs in at any hour again). */
export function ClearSignInHoursForm({ orgId }: { orgId: string }) {
  const [state, formAction, pending] = useActionState<FormState>(clearSignInHoursAction.bind(null, orgId), null);
  return (
    <form action={formAction} className="space-y-2">
      <FormNotice message={state?.ok ? state.message : null} />
      {state && !state.ok ? <FormError message={state.message} /> : null}
      <SubmitButton variant="secondary" pending={pending} pendingText="מסירים…">
        הסרת ההגבלה
      </SubmitButton>
    </form>
  );
}

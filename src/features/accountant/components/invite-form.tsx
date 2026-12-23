"use client";

import { useActionState } from "react";

import { FormError } from "@/components/ui/feedback";
import { TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";
import { submitWith } from "@/lib/use-submit";

import { inviteAccountantAction } from "../actions";

/** CHN-03: the owner invites the business's accountant by the email they sign in with. */
export function InviteAccountantForm({ orgId }: { orgId: string }) {
  const [state, dispatch, pending] = useActionState<FormState, FormData>(inviteAccountantAction.bind(null, orgId), null);
  const failure = state && !state.ok ? state : null;
  return (
    <form onSubmit={submitWith(dispatch)} className="space-y-3" noValidate>
      <TextField
        label="האימייל של רואה החשבון"
        name="email"
        type="email"
        dir="ltr"
        autoComplete="off"
        maxLength={254}
        required
        defaultValue={failure?.values?.email}
        hint="הכתובת שבה רואה החשבון נכנס למערכת (או יירשם אליה)"
        error={failure?.fieldErrors?.email}
      />
      <FormError message={failure && !failure.fieldErrors ? failure.message : null} />
      {state?.ok ? (
        <p role="status" className="text-md text-ink">
          ההזמנה נשמרה. בקשו מרואה החשבון להיכנס עם הכתובת הזאת לכתובת <span dir="ltr">/accountant</span> ולאשר אותה (צריך אימות דו-שלבי).
        </p>
      ) : null}
      <SubmitButton pending={pending}>הזמנת רואה חשבון</SubmitButton>
    </form>
  );
}

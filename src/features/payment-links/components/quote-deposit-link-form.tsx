"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { Checkbox } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { saveQuoteDepositLinkAction } from "../deposit-actions";

type Props = { orgId: string; on: boolean };

/** QUO-19 part two (owner (484) ב): a payment link for the first payment of the schedule when the customer accepts. Off by default. */
export function QuoteDepositLinkForm({ orgId, on }: Props) {
  const [state, formAction] = useActionState<FormState, FormData>(saveQuoteDepositLinkAction.bind(null, orgId), null);
  const failure = state && !state.ok ? state : null;
  const checked = failure?.values ? failure.values.quote_accept_deposit_link === "on" : on;
  return (
    <form action={formAction} noValidate className="space-y-3">
      <Checkbox
        key={String(checked)}
        name="quote_accept_deposit_link"
        label="קישור תשלום למקדמה כשהלקוח מאשר"
        hint="כשלקוח מאשר הצעה שיש בה פריסת תשלומים, נוצר אוטומטית קישור תשלום אחד על סכום התשלום הראשון בפריסה. אם כבר נשלח קישור תשלום להצעה, לא נוצר עוד אחד."
        defaultChecked={checked}
      />
      <FormError message={failure?.fieldErrors ? undefined : failure?.message} />
      <FormNotice message={state?.ok ? state.message : null} />
      <SubmitButton>שמירה</SubmitButton>
    </form>
  );
}

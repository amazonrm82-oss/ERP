"use client";

import { useActionState } from "react";

import { FormError } from "@/components/ui/feedback";
import { SelectField, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";
import { submitWith } from "@/lib/use-submit";

import { billProjectHoursAction } from "../time-actions";

type Props = {
  orgId: string;
  projectId: string;
  // the billable hours not billed yet, as the person sees them
  minutesLabel: string;
  // the project's own hourly price, shekels, as a starting value
  defaultPrice: string;
  drafts: Array<{ id: string; label: string }>;
};

/**
 * PRJ-05: billable hours of the project become lines of a draft order of its customer, one line per employee (owner (1010)
 * ב), priced by the employee's own rate of the day (owner (1019) ב), else the price typed, else the project's rate. The order then opens; deleting the line or the draft, or cancelling the order (owner (1009)
 * ב), releases the hours.
 */
export function BillHoursForm({ orgId, projectId, minutesLabel, defaultPrice, drafts }: Props) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(billProjectHoursAction.bind(null, orgId, projectId), null);
  const failure = state && !state.ok ? state : null;
  const errors = failure?.fieldErrors ?? {};
  const values = failure?.values;
  return (
    <form onSubmit={submitWith(formAction)} className="space-y-3 rounded-md border border-line p-3" noValidate>
      <p className="text-md font-medium text-ink">{`חיוב שעות: ${minutesLabel} לחיוב שעוד לא חויבו`}</p>
      {failure && Object.keys(errors).length === 0 ? <FormError message={failure.message} /> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField
          label="מחיר לשעה לשעות בלי תעריף עובד (₪)"
          name="hourly_price"
          inputMode="decimal"
          dir="ltr"
          defaultValue={values?.hourly_price ?? defaultPrice}
          error={errors.hourly_price}
          hint="נוצרת שורה לכל עובד. שעות של עובד שיש לו תעריף מחויבות לפי התעריף שלו ביום הרישום; המחיר כאן רק לשעות שאין להן תעריף, באותו מצב מע״מ של ההזמנה."
        />
        <SelectField label="להזמנה" name="order_id" defaultValue={values?.order_id ?? "new"} error={errors.order_id}>
          <option value="new">טיוטת הזמנה חדשה</option>
          {drafts.map((draft) => (
            <option key={draft.id} value={draft.id}>
              {draft.label}
            </option>
          ))}
        </SelectField>
      </div>
      <SubmitButton pending={pending} variant="secondary">
        העברה לטיוטת הזמנה
      </SubmitButton>
    </form>
  );
}

"use client";

import { useActionState, useState } from "react";

import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { DateField } from "@/components/ui/date-picker";
import { Dialog } from "@/components/ui/dialog";
import { FormError } from "@/components/ui/feedback";
import { TextField } from "@/components/ui/field";
import { PlusIcon } from "@/components/ui/icons";
import { SubmitButton } from "@/components/ui/submit-button";
import { FormGuard } from "@/components/ui/unsaved-changes";
import type { FormState } from "@/lib/action-result";

import { cancelPaymentLinkAction, createPaymentLinkAction } from "../actions";
import { PAYMENT_LINK_DAYS_MAX, PAYMENT_LINK_INSTALLMENTS_MAX, type PaymentLinkSource } from "../schema";

export type AmountPick = { key: string; label: string; value: string };

// LNK-02: "קישור תשלום" and its form (amount, maximum instalments, last day), and cancelling a pending link.

export function CreatePaymentLinkButton({
  orgId,
  source,
  defaultAmount,
  defaultLastDay,
  today,
  lastDayMax,
  amountHint,
  picks = [],
}: {
  orgId: string;
  source: PaymentLinkSource;
  // "1,170.00" or "": the amount the form starts with (what is open, or the next schedule step)
  defaultAmount: string;
  // QUO-19: the payment schedule's steps that fit, as amount shortcuts
  picks?: AmountPick[];
  defaultLastDay: string;
  today: string;
  lastDayMax: string;
  amountHint: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
        <PlusIcon />
        קישור תשלום
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="קישור תשלום חדש"
        description="הלקוח משלם בדף של ספק הסליקה. פרטי הכרטיס לא עוברים דרכנו ולא נשמרים אצלנו."
        variant="sheet"
      >
        {open ? (
          <CreateForm
            orgId={orgId}
            source={source}
            defaultAmount={defaultAmount}
            defaultLastDay={defaultLastDay}
            today={today}
            lastDayMax={lastDayMax}
            amountHint={amountHint}
            picks={picks}
            onDone={() => setOpen(false)}
            onCancel={() => setOpen(false)}
          />
        ) : null}
      </Dialog>
    </>
  );
}

/** The new link's form (amount, instalments, last day); MNY-02's debt window uses it too and gets the new link's id. */
export function CreateForm({
  orgId,
  source,
  defaultAmount,
  defaultLastDay,
  today,
  lastDayMax,
  amountHint,
  picks,
  onDone,
  onCancel,
}: {
  orgId: string;
  source: PaymentLinkSource;
  defaultAmount: string;
  defaultLastDay: string;
  today: string;
  lastDayMax: string;
  amountHint: string;
  picks: AmountPick[];
  onDone: (linkId: string | null) => void;
  onCancel: () => void;
}) {
  const action = createPaymentLinkAction.bind(null, orgId, source);
  const [state, formAction] = useActionState<FormState<{ id: string }>, FormData>(async (prev, formData) => {
    const result = await action(prev, formData);
    if (result?.ok) onDone(result.data?.id ?? null);
    return result;
  }, null);
  const failure = state && !state.ok ? state : null;
  const values = failure?.values;
  const errors = failure?.fieldErrors ?? {};
  const [amount, setAmount] = useState(values?.amount ?? defaultAmount);
  return (
    <form action={formAction} className="space-y-4" noValidate>
      <FormGuard state={state} />
      <FormError message={failure && !failure.fieldErrors ? failure.message : null} />
      <TextField
        label="סכום לתשלום (₪)"
        name="amount"
        required
        dir="ltr"
        inputMode="decimal"
        value={amount}
        onChange={(event) => setAmount(event.target.value)}
        hint={amountHint}
        error={errors.amount}
      />
      {picks.length > 0 ? (
        <div role="group" aria-label="סכום לפי לוח התשלומים" className="-mt-2 flex flex-wrap gap-2">
          {picks.map((pick) => (
            <Button key={pick.key} variant="secondary" size="sm" aria-pressed={amount === pick.value} onClick={() => setAmount(pick.value)}>
              {pick.label}
            </Button>
          ))}
        </div>
      ) : null}
      <TextField
        label="מספר תשלומים מרבי בכרטיס"
        name="max_installments"
        dir="ltr"
        inputMode="numeric"
        defaultValue={values?.max_installments ?? "1"}
        hint={`בין 1 ל-${PAYMENT_LINK_INSTALLMENTS_MAX}. הלקוח בוחר עד המספר הזה.`}
        error={errors.max_installments}
      />
      <DateField
        label="יום אחרון לתשלום"
        name="expires_on"
        required
        defaultValue={values?.expires_on ?? defaultLastDay}
        min={today}
        max={lastDayMax}
        hint={`עד ${PAYMENT_LINK_DAYS_MAX} יום קדימה. בסוף היום הזה הקישור מפסיק לעבוד.`}
        error={errors.expires_on}
      />
      <div className="flex flex-wrap gap-2 pt-1">
        <SubmitButton pendingText="יוצרים…">יצירת הקישור</SubmitButton>
        <Button variant="ghost" onClick={onCancel}>
          ביטול
        </Button>
      </div>
    </form>
  );
}

export function CancelPaymentLinkButton({ orgId, source, linkId, label }: { orgId: string; source: PaymentLinkSource; linkId: string; label: string }) {
  return (
    <ConfirmButton
      title={`לבטל את קישור התשלום ${label}?`}
      description="הקישור יפסיק לעבוד מיד. הוא לא נמחק: הוא נשאר ברשימה, מסומן כמבוטל."
      confirmLabel="ביטול הקישור"
      action={cancelPaymentLinkAction.bind(null, orgId, source, linkId)}
    >
      ביטול
    </ConfirmButton>
  );
}

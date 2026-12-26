"use client";

import { useActionState } from "react";

import { ConfirmButton } from "@/components/ui/confirm-button";
import { TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { applyCouponAction, removeCouponAction } from "../actions";
import type { CouponDocumentKind } from "../schema";

/** DSC-03: type a code to put its discount on the draft, or take the coupon off. */
export function DocumentCouponForm({
  orgId,
  kind,
  documentId,
  current,
}: {
  orgId: string;
  kind: CouponDocumentKind;
  documentId: string;
  current: { code: string; name: string } | null;
}) {
  const [state, formAction] = useActionState<FormState, FormData>(applyCouponAction.bind(null, orgId, kind, documentId), null);
  const failure = state && !state.ok ? state : null;
  return (
    <div className="space-y-3">
      {current ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-md">
            קופון: <span dir="ltr" className="font-semibold">{current.code}</span> · <bdi>{current.name}</bdi>
          </p>
          <ConfirmButton
            variant="secondary"
            title="להסיר את הקופון?"
            description="ההנחה של הקופון יורדת מהמסמך."
            confirmLabel="הסרה"
            action={removeCouponAction.bind(null, orgId, kind, documentId)}
          >
            הסרת הקופון
          </ConfirmButton>
        </div>
      ) : null}
      <form action={formAction} className="flex flex-wrap items-end gap-2" noValidate>
        <TextField
          label={current ? "קוד אחר" : "קוד קופון"}
          name="code"
          dir="ltr"
          autoComplete="off"
          maxLength={40}
          className="w-48"
          defaultValue={failure?.values?.code ?? ""}
          error={failure?.fieldErrors?.code ?? (failure && !failure.fieldErrors ? failure.message : undefined)}
        />
        <SubmitButton variant="secondary" pendingText="בודקים…">
          החלה
        </SubmitButton>
      </form>
      <p className="text-sm text-ink-soft">הקופון נכנס כהנחה על המסמך. הנחה מעל התקרה של התפקיד תצטרך אישור לפני השליחה, כמו כל הנחה.</p>
    </div>
  );
}

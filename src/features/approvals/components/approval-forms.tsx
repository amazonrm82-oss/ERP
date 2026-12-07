"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { TextareaField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";
import { submitWith } from "@/lib/use-submit";

import { decideApprovalAction, requestApprovalAction, requestDealCustomerApprovalAction } from "../actions";
import { APPROVAL_NOTE_MAX } from "../model";
import type { ApprovalSubject, SubjectType } from "../paths";

/** APR-02: asks for an approval of the subject as it is now (a draft quote or order, a deal's lines), with an optional note. */
export function RequestApprovalForm({ orgId, type, subjectId }: { orgId: string; type: SubjectType; subjectId: string }) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(requestApprovalAction.bind(null, orgId, type, subjectId), null);
  const failure = state && !state.ok ? state : null;
  return (
    <form onSubmit={submitWith(formAction)} className="space-y-3" noValidate>
      <FormNotice message={state?.ok ? (state.message ?? null) : null} />
      <FormError message={failure?.message ?? null} />
      <TextareaField
        label="הערה למאשר (לא חובה)"
        name="note"
        rows={2}
        maxLength={APPROVAL_NOTE_MAX}
        defaultValue={failure?.values?.note ?? ""}
        hint="למשל למה ההנחה הזאת נחוצה."
      />
      <SubmitButton pending={pending} pendingText="שולחים…">
        בקשת אישור
      </SubmitButton>
    </form>
  );
}

/** ANS-644 (owner (644) ב): asks for an approval of a won deal's customer change (the customer the edit form sent). */
export function RequestDealCustomerApprovalForm({
  orgId,
  dealId,
  contactId,
  companyId,
}: {
  orgId: string;
  dealId: string;
  contactId: string | null;
  companyId: string | null;
}) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(
    requestDealCustomerApprovalAction.bind(null, orgId, dealId, contactId, companyId),
    null,
  );
  const failure = state && !state.ok ? state : null;
  if (state?.ok) return <FormNotice message={state.message ?? null} />;
  return (
    <form onSubmit={submitWith(formAction)} className="space-y-3 rounded-md border border-line p-3" noValidate>
      <FormError message={failure?.message ?? null} />
      <TextareaField
        label="הערה למאשר (לא חובה)"
        name="note"
        rows={2}
        maxLength={APPROVAL_NOTE_MAX}
        defaultValue={failure?.values?.note ?? ""}
        hint="למשל למה צריך להחליף את הלקוח."
      />
      <SubmitButton pending={pending} pendingText="שולחים…">
        בקשת אישור להחלפת הלקוח
      </SubmitButton>
    </form>
  );
}

/**
 * APR-02: approve, or decline with a reason; works the same on a phone (one column, full-width buttons). The database
 * re-reads the quote first: a quote that changed since the request voids it.
 */
export function DecideApprovalForm({ orgId, requestId, subject }: { orgId: string; requestId: string; subject: ApprovalSubject | null }) {
  const [approveState, approveAction, approving] = useActionState<FormState, FormData>(
    decideApprovalAction.bind(null, orgId, requestId, subject, "approve"),
    null,
  );
  const [declineState, declineAction, declining] = useActionState<FormState, FormData>(
    decideApprovalAction.bind(null, orgId, requestId, subject, "decline"),
    null,
  );
  const done = approveState?.ok ? approveState : declineState?.ok ? declineState : null;
  if (done) {
    return <FormNotice message={done.message ?? "התשובה נשמרה."} />;
  }
  const approveFailure = approveState && !approveState.ok ? approveState : null;
  const declineFailure = declineState && !declineState.ok ? declineState : null;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <form onSubmit={submitWith(approveAction)} className="space-y-2" noValidate>
        <FormError message={approveFailure?.message ?? null} />
        <TextareaField label="הערה (לא חובה)" name="note" rows={2} maxLength={APPROVAL_NOTE_MAX} defaultValue={approveFailure?.values?.note ?? ""} />
        <SubmitButton pending={approving} pendingText="מאשרים…" className="w-full sm:w-auto">
          אישור
        </SubmitButton>
      </form>
      <form onSubmit={submitWith(declineAction)} className="space-y-2" noValidate>
        {declineFailure && !declineFailure.fieldErrors?.note ? <FormError message={declineFailure.message} /> : null}
        <TextareaField
          label="סיבת הדחייה"
          name="note"
          rows={2}
          required
          maxLength={APPROVAL_NOTE_MAX}
          defaultValue={declineFailure?.values?.note ?? ""}
          error={declineFailure?.fieldErrors?.note}
        />
        <SubmitButton pending={declining} pendingText="דוחים…" variant="secondary" className="w-full sm:w-auto">
          דחייה
        </SubmitButton>
      </form>
    </div>
  );
}

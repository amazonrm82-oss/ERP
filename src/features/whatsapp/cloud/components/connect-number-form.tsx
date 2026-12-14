"use client";

import { useActionState } from "react";

import { TextField } from "@/components/ui/field";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { connectNumberAction, replaceTokenAction } from "../actions";

/**
 * WA-02: connects a WhatsApp Business number (its phone number id, the WABA id, a name and an access token). The token field
 * is never filled back in. Until Meta approves the app the details are pasted by hand; the "connect with WhatsApp" button
 * (Meta's embedded signup) comes with the real provider.
 */
export function ConnectNumberForm({ orgId }: { orgId: string }) {
  const [state, formAction] = useActionState<FormState, FormData>(connectNumberAction.bind(null, orgId), null);
  const failure = state && !state.ok ? state : null;
  const errors = failure?.fieldErrors ?? {};
  return (
    <form action={formAction} className="space-y-4" noValidate>
      <FormError message={failure && !failure.fieldErrors ? failure.message : null} />
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="שם המספר (רק בשבילכם)" name="name" maxLength={120} required defaultValue={failure?.values?.name ?? ""} error={errors.name} />
        <TextField
          label="מזהה מספר הטלפון (Phone number ID)"
          name="phone_number_id"
          inputMode="numeric"
          dir="ltr"
          maxLength={40}
          required
          defaultValue={failure?.values?.phone_number_id ?? ""}
          error={errors.phone_number_id}
          hint="מופיע ב-WhatsApp Manager, תחת מספרי הטלפון."
        />
        <TextField
          label="מזהה החשבון העסקי (WABA ID, לא חובה)"
          name="waba_id"
          inputMode="numeric"
          dir="ltr"
          maxLength={40}
          defaultValue={failure?.values?.waba_id ?? ""}
          error={errors.waba_id}
        />
      </div>
      <TextField
        label="טוקן הגישה"
        name="token"
        type="password"
        dir="ltr"
        autoComplete="off"
        spellCheck={false}
        maxLength={4000}
        required
        error={errors.token}
        hint="הטוקן נשמר מוצפן ולא מוצג שוב, גם לא לכם."
      />
      <SubmitButton>חיבור המספר</SubmitButton>
      <FormNotice message={state?.ok ? (state.message ?? null) : null} />
    </form>
  );
}

/** WA-02: a new token for a connected number (an expired or revoked one). */
export function ReplaceNumberTokenForm({ orgId, integrationId }: { orgId: string; integrationId: string }) {
  const [state, formAction] = useActionState<FormState, FormData>(replaceTokenAction.bind(null, orgId, integrationId), null);
  const failure = state && !state.ok ? state : null;
  return (
    <form action={formAction} className="space-y-3" noValidate>
      <FormError message={failure && !failure.fieldErrors ? failure.message : null} />
      <TextField
        label="טוקן חדש למספר"
        name="token"
        type="password"
        dir="ltr"
        autoComplete="off"
        spellCheck={false}
        maxLength={4000}
        required
        error={failure?.fieldErrors?.token}
        hint="מחליף את הטוקן השמור. הטוקן הקודם לא נשמר בשום מקום."
      />
      <SubmitButton variant="secondary">החלפת הטוקן</SubmitButton>
      <FormNotice message={state?.ok ? (state.message ?? null) : null} />
    </form>
  );
}

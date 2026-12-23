"use client";

import { useActionState } from "react";

import { TextField } from "@/components/ui/field";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { connectTiktokAction, replaceTiktokTokenAction, testTiktokConnectionAction } from "../actions";

/** CAP-13: connects a TikTok advertiser account (its id, a name and the access token, stored encrypted, never shown again). */
export function ConnectTiktokForm({ orgId }: { orgId: string }) {
  const [state, formAction] = useActionState<FormState, FormData>(connectTiktokAction.bind(null, orgId), null);
  const failure = state && !state.ok ? state : null;
  const errors = failure?.fieldErrors ?? {};
  return (
    <form action={formAction} className="space-y-4" noValidate>
      <FormError message={failure && !failure.fieldErrors ? failure.message : null} />
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="שם החיבור (רק בשבילכם)" name="name" maxLength={120} required defaultValue={failure?.values?.name ?? "TikTok"} error={errors.name} />
        <TextField
          label="מזהה המפרסם ב-TikTok"
          name="advertiser_id"
          inputMode="numeric"
          dir="ltr"
          maxLength={40}
          required
          defaultValue={failure?.values?.advertiser_id ?? ""}
          error={errors.advertiser_id}
          hint="מספר שמופיע ב-TikTok Ads Manager, ליד שם החשבון."
        />
      </div>
      <TextField
        label="טוקן הגישה של חשבון המפרסם"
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
      <SubmitButton>חיבור החשבון</SubmitButton>
      <FormNotice message={state?.ok ? (state.message ?? null) : null} />
    </form>
  );
}

/** CAP-13: a new token for a connected advertiser. */
export function ReplaceTiktokTokenForm({ orgId, integrationId }: { orgId: string; integrationId: string }) {
  const [state, formAction] = useActionState<FormState, FormData>(replaceTiktokTokenAction.bind(null, orgId, integrationId), null);
  const failure = state && !state.ok ? state : null;
  return (
    <form action={formAction} className="space-y-3" noValidate>
      <FormError message={failure && !failure.fieldErrors ? failure.message : null} />
      <TextField
        label="טוקן חדש לחשבון"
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

/**
 * Owner (835) ב: "בדיקת החיבור" with the STORED token (INT-01's pattern). The server reads and decrypts the token itself;
 * nothing is typed here and nothing of the token reaches the browser. 5 tests per connection in 10 minutes.
 */
export function TestTiktokConnectionForm({ orgId, integrationId }: { orgId: string; integrationId: string }) {
  const [state, formAction] = useActionState<FormState, FormData>(testTiktokConnectionAction.bind(null, orgId, integrationId), null);
  const failure = state && !state.ok ? state : null;
  return (
    <form action={formAction} className="space-y-3">
      <FormError message={failure ? failure.message : null} />
      <SubmitButton variant="secondary">בדיקת החיבור</SubmitButton>
      <p className="text-sm text-ink-soft">הבדיקה נעשית עם הטוקן השמור, מול TikTok. אפשר לבדוק עד 5 פעמים ב-10 דקות.</p>
      <FormNotice message={state?.ok ? (state.message ?? null) : null} />
    </form>
  );
}

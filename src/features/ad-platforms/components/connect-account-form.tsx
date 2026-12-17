"use client";

import { useActionState } from "react";

import { SelectField, TextField } from "@/components/ui/field";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { connectAdAccountAction } from "../actions";
import { AD_PLATFORM_LABELS } from "../model";
import type { AdPlatform } from "../providers/types";

/** ADS-02 .. ADS-04: connects an ad account (its id, a name and an access token). The token is never filled back in. */
export function ConnectAdAccountForm({ orgId, platforms }: { orgId: string; platforms: AdPlatform[] }) {
  const [state, formAction] = useActionState<FormState, FormData>(connectAdAccountAction.bind(null, orgId), null);
  const failure = state && !state.ok ? state : null;
  const errors = failure?.fieldErrors ?? {};
  return (
    <form action={formAction} className="space-y-4" noValidate>
      <FormError message={failure && !failure.fieldErrors ? failure.message : null} />
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField label="פלטפורמה" name="platform" defaultValue={failure?.values?.platform ?? platforms[0]} error={errors.platform}>
          {platforms.map((p) => (
            <option key={p} value={p}>
              {AD_PLATFORM_LABELS[p]}
            </option>
          ))}
        </SelectField>
        <TextField label="שם החשבון (רק בשבילכם)" name="name" maxLength={120} required defaultValue={failure?.values?.name ?? ""} error={errors.name} />
        <TextField
          label="מזהה החשבון"
          name="account_id"
          inputMode="numeric"
          dir="ltr"
          maxLength={44}
          required
          defaultValue={failure?.values?.account_id ?? ""}
          error={errors.account_id}
          hint="ב-Meta: מזהה חשבון המודעות. ב-Google Ads: מזהה הלקוח (10 ספרות)."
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
      <SubmitButton>חיבור החשבון</SubmitButton>
      <FormNotice message={state?.ok ? (state.message ?? null) : null} />
    </form>
  );
}

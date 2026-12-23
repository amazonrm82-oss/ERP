"use client";

import { useActionState } from "react";

import { TextField } from "@/components/ui/field";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { SubmitButton } from "@/components/ui/submit-button";
import { ShownOnce } from "@/features/ad-leads/components/shown-once";
import type { FormState } from "@/lib/action-result";

import { connectGoogleLeadsAction, replaceGoogleKeyAction, type GoogleKeyShown } from "../actions";

function KeyShown({ state }: { state: FormState<GoogleKeyShown> }) {
  if (!state?.ok || !state.data) return null;
  return (
    <div className="space-y-3 rounded-md border border-line p-3">
      <FormNotice message={state.message ?? null} />
      <ShownOnce label="כתובת ה-Webhook" value={state.data.url} />
      <ShownOnce label="מפתח (Key)" value={state.data.key} />
      <p className="text-sm text-ink-soft">
        ב-Google Ads: בטופס הלידים של הקמפיין, תחת &quot;שילוב עם מערכת CRM&quot;, הדביקו את הכתובת בשדה ה-Webhook URL ואת המפתח בשדה ה-Key,
        ושלחו נתוני בדיקה. כשהבדיקה תגיע, החיבור יסומן כמאומת.
      </p>
    </div>
  );
}

/** CAP-13: connects Google Ads lead forms; the address and the key are shown once after it is made. */
export function ConnectGoogleLeadsForm({ orgId }: { orgId: string }) {
  const [state, formAction] = useActionState<FormState<GoogleKeyShown>, FormData>(connectGoogleLeadsAction.bind(null, orgId), null);
  const failure = state && !state.ok ? state : null;
  if (state?.ok) return <KeyShown state={state} />;
  return (
    <form action={formAction} className="space-y-4" noValidate>
      <FormError message={failure && !failure.fieldErrors ? failure.message : null} />
      <TextField
        label="שם החיבור (רק בשבילכם)"
        name="name"
        maxLength={120}
        required
        defaultValue={failure?.values?.name ?? "Google Ads"}
        error={failure?.fieldErrors?.name}
      />
      <SubmitButton pendingText="יוצרים…">יצירת כתובת ומפתח</SubmitButton>
    </form>
  );
}

/** CAP-13: a new key for the connection (the old one stops working at once), shown once. */
export function ReplaceGoogleKeyForm({ orgId, integrationId }: { orgId: string; integrationId: string }) {
  const [state, formAction] = useActionState<FormState<GoogleKeyShown>, FormData>(replaceGoogleKeyAction.bind(null, orgId, integrationId), null);
  const failure = state && !state.ok ? state : null;
  if (state?.ok) return <KeyShown state={state} />;
  return (
    <form action={formAction} className="space-y-3" noValidate>
      <FormError message={failure ? failure.message : null} />
      <p className="text-sm text-ink-soft">מפתח חדש מחליף את הקודם מיד, וצריך להדביק אותו ב-Google Ads. השתמשו בזה אם המפתח אבד או נחשף.</p>
      <SubmitButton variant="secondary" pendingText="יוצרים…">
        יצירת מפתח חדש
      </SubmitButton>
    </form>
  );
}

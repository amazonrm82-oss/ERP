"use client";

import { useActionState, useState } from "react";

import { FormError } from "@/components/ui/feedback";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";
import { submitWith } from "@/lib/use-submit";

import { createWebhookAction, type CreatedSecret } from "../actions";
import { SecretReveal } from "./secret-reveal";
import { WebhookFields } from "./webhook-fields";

/** API-04: a new webhook; its signing secret is shown once. "שמרתי, סיום" remounts the form, so the secret leaves the state. */
export function NewWebhookForm({ orgId }: { orgId: string }) {
  const [round, setRound] = useState(0);
  return <WebhookForm key={round} orgId={orgId} onDone={() => setRound((n) => n + 1)} />;
}

function WebhookForm({ orgId, onDone }: { orgId: string; onDone: () => void }) {
  const [state, dispatch, pending] = useActionState<FormState<CreatedSecret>, FormData>(createWebhookAction.bind(null, orgId), null);
  const failure = state && !state.ok ? state : null;
  const created = state && state.ok && state.data ? state.data : null;
  if (created) return <SecretReveal secret={created.secret} onDone={onDone} />;
  const errors = failure?.fieldErrors;
  return (
    <form onSubmit={submitWith(dispatch)} className="space-y-4" noValidate>
      <WebhookFields errors={errors} />
      <SubmitButton pending={pending} pendingText="מוסיפים…">
        הוספת כתובת
      </SubmitButton>
      <FormError message={errors?.name || errors?.url || errors?.events ? null : failure?.message} />
    </form>
  );
}

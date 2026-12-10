"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { setAiEnabledAction } from "../settings-actions";

/** AI-01: one button turns AI on, or off. */
export function AiSwitchForm({ orgId, on }: { orgId: string; on: boolean }) {
  const [state, formAction] = useActionState<FormState, FormData>(setAiEnabledAction.bind(null, orgId, !on), null);
  return (
    <form action={formAction} className="space-y-3">
      <FormError message={state && !state.ok ? state.message : null} />
      <FormNotice message={state?.ok ? (state.message ?? null) : null} />
      <SubmitButton variant={on ? "secondary" : "primary"} pendingText="שומרים…">
        {on ? "כיבוי AI בעסק" : "הפעלת AI בעסק"}
      </SubmitButton>
    </form>
  );
}

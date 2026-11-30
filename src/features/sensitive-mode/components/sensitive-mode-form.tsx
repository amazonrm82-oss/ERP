"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { setSensitiveModeAction } from "../actions";

/** PRV-05: one button turns the mode on, or off. */
export function SensitiveModeForm({ orgId, on }: { orgId: string; on: boolean }) {
  const [state, formAction] = useActionState<FormState, FormData>(setSensitiveModeAction.bind(null, orgId, !on), null);
  return (
    <form action={formAction} className="space-y-3">
      <FormError message={state && !state.ok ? state.message : null} />
      <FormNotice message={state?.ok ? (state.message ?? null) : null} />
      <SubmitButton variant={on ? "secondary" : "primary"} pendingText="שומרים…">
        {on ? "כיבוי מצב מידע רגיש" : "הפעלת מצב מידע רגיש"}
      </SubmitButton>
    </form>
  );
}

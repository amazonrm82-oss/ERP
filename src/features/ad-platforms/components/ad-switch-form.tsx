"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { setAdSwitchAction } from "../actions";

/** ADS-02 .. ADS-04: one button turns sending conversion events, or pulling the daily spend, on or off. */
export function AdSwitchForm({ orgId, which, on, onText, offText }: { orgId: string; which: "conversions" | "spend"; on: boolean; onText: string; offText: string }) {
  const [state, formAction] = useActionState<FormState, FormData>(setAdSwitchAction.bind(null, orgId, which, !on), null);
  return (
    <form action={formAction} className="space-y-3">
      <FormError message={state && !state.ok ? state.message : null} />
      <FormNotice message={state?.ok ? (state.message ?? null) : null} />
      <SubmitButton variant={on ? "secondary" : "primary"} pendingText="שומרים…">
        {on ? offText : onText}
      </SubmitButton>
    </form>
  );
}

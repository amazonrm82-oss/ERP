"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { SelectField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { setAiToneAction } from "../settings-actions";
import { AI_TEXTS } from "../texts";
import { AI_TONE_LABELS, AI_TONES, type AiTone } from "../tone";

/** AI-04: the tone of message drafts, from a closed list (open question 698, built as (א) meanwhile). */
export function AiToneForm({ orgId, tone }: { orgId: string; tone: AiTone | null }) {
  const [state, formAction] = useActionState<FormState, FormData>(setAiToneAction.bind(null, orgId), null);
  return (
    <form action={formAction} className="max-w-sm space-y-3">
      <FormError message={state && !state.ok ? state.message : null} />
      <FormNotice message={state?.ok ? (state.message ?? null) : null} />
      <SelectField label={AI_TEXTS.toneTitle} name="tone" defaultValue={tone ?? ""} hint={AI_TEXTS.toneHint}>
        <option value="">{AI_TEXTS.toneNone}</option>
        {AI_TONES.map((key) => (
          <option key={key} value={key}>
            {AI_TONE_LABELS[key]}
          </option>
        ))}
      </SelectField>
      <SubmitButton variant="secondary" pendingText="שומרים…">
        {AI_TEXTS.toneSave}
      </SubmitButton>
    </form>
  );
}

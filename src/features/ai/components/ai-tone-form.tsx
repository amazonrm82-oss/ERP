"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { SelectField, TextareaField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { setAiToneAction } from "../settings-actions";
import { AI_TEXTS } from "../texts";
import { AI_TONE_LABELS, AI_TONE_NOTE_MAX, AI_TONES, type AiTone } from "../tone";

/** AI-04 (owner's answer (698) ג): the tone of message drafts from a closed list, and the business's own voice (free, 300). */
export function AiToneForm({ orgId, tone, toneNote }: { orgId: string; tone: AiTone | null; toneNote: string | null }) {
  const [state, formAction] = useActionState<FormState, FormData>(setAiToneAction.bind(null, orgId), null);
  return (
    <form action={formAction} className="max-w-lg space-y-3">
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
      <TextareaField
        label={AI_TEXTS.toneNoteTitle}
        name="tone_note"
        rows={3}
        maxLength={AI_TONE_NOTE_MAX}
        defaultValue={toneNote ?? ""}
        hint={AI_TEXTS.toneNoteHint}
      />
      <SubmitButton variant="secondary" pendingText="שומרים…">
        {AI_TEXTS.toneSave}
      </SubmitButton>
    </form>
  );
}

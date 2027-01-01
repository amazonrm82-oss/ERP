"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { TextareaField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { AI_KNOWLEDGE_MAX } from "../knowledge";
import { setAiKnowledgeAction } from "../settings-actions";
import { AI_TEXTS } from "../texts";

/** AIX-05 (owner's answer 1141 ב): what AI reply drafts may answer from (hours, services, common questions), up to 2,000. */
export function AiKnowledgeForm({ orgId, knowledge }: { orgId: string; knowledge: string | null }) {
  const [state, formAction] = useActionState<FormState, FormData>(setAiKnowledgeAction.bind(null, orgId), null);
  return (
    <form action={formAction} className="max-w-lg space-y-3">
      <FormError message={state && !state.ok ? state.message : null} />
      <FormNotice message={state?.ok ? (state.message ?? null) : null} />
      <TextareaField
        label={AI_TEXTS.knowledgeTitle}
        name="knowledge_text"
        rows={6}
        maxLength={AI_KNOWLEDGE_MAX}
        defaultValue={knowledge ?? ""}
        hint={AI_TEXTS.knowledgeHint}
      />
      <SubmitButton variant="secondary" pendingText="שומרים…">
        {AI_TEXTS.knowledgeSave}
      </SubmitButton>
    </form>
  );
}

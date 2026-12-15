"use client";

import { useActionState, useEffect, useRef } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { Checkbox, TextareaField } from "@/components/ui/field";

import { DictationHint } from "./dictation-hint";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { addNoteAction } from "../actions";
import { PRIVATE_NOTE_HINT, type TimelineSubject } from "../schema";

/**
 * A short note right under the call buttons (FXU-03): after a call on the
 * phone, the summary is one tap away instead of below everything. It lands in
 * the timeline like any note.
 */
// onSaved: after each saved note (UX-01's side panel redraws its timeline)
// internal (MSG-07): the inbox's internal note, always a private note (GAP-05), never sent to the customer
export function QuickNote({
  orgId,
  subject,
  className,
  onSaved,
  internal = false,
}: {
  orgId: string;
  subject: TimelineSubject;
  className?: string;
  onSaved?: () => void;
  internal?: boolean;
}) {
  const [state, formAction] = useActionState<FormState<{ id: string }>, FormData>(addNoteAction.bind(null, orgId, subject), null);
  useSaved(state, onSaved);
  const failure = state && !state.ok ? state : null;
  return (
    <form action={formAction} className={className}>
      <input type="hidden" name="type" value="note" />
      <TextareaField
        label={internal ? "הערה פנימית" : "הערה קצרה"}
        hint={internal ? "רק לצוות: נשמרת כהערה פרטית ברשומה ולא נשלחת ללקוח." : undefined}
        name="body"
        rows={2}
        maxLength={5000}
        placeholder="מה סוכם בשיחה?"
        defaultValue={failure?.values?.body}
        error={failure?.fieldErrors?.body}
      />
      {/* AI-06 (706) ג: the keyboard's microphone, on touch screens only */}
      <DictationHint className="mt-1" />
      {/* GAP-05 */}
      {internal ? (
        <input type="hidden" name="private" value="on" />
      ) : (
        <Checkbox
          key={`private-${failure?.values?.private ?? ""}`}
          name="private"
          label="הערה פרטית"
          hint={PRIVATE_NOTE_HINT}
          defaultChecked={failure?.values?.private === "on"}
          className="mt-2"
        />
      )}
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <SubmitButton size="sm" pendingText="שומרים…">
          שמירת ההערה
        </SubmitButton>
        <FormNotice message={state?.ok ? (internal ? "ההערה הפנימית נשמרה ברשומה." : "ההערה נשמרה בציר הזמן.") : null} className="py-1.5" />
      </div>
      {failure?.fieldErrors?.private ? <FormError message={failure.fieldErrors.private} className="mt-2" /> : null}
      {failure && !failure.fieldErrors ? <FormError message={failure.message} className="mt-2" /> : null}
    </form>
  );
}

/** Calls onSaved once per successful save (each save is a new state object). */
function useSaved(state: FormState<{ id: string }>, onSaved: (() => void) | undefined) {
  const seen = useRef(state);
  useEffect(() => {
    if (state !== seen.current && state?.ok) onSaved?.();
    seen.current = state;
  }, [state, onSaved]);
}

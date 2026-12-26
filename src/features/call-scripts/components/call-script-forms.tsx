"use client";

import { useActionState, useState, useTransition } from "react";

import { ActionButton } from "@/components/action-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { SelectField, TextareaField, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { createCallScriptAction, deleteCallScriptAction, setCallScriptActiveAction, updateCallScriptAction } from "../actions";
import { CALL_SCRIPT_BODY_MAX, CALL_SCRIPT_KIND_LABELS, CALL_SCRIPT_KINDS, CALL_SCRIPT_TITLE_MAX, type CallScript } from "../defaults";

export type StageChoice = { id: string; label: string };

type Values = { kind?: string; title?: string; body?: string; stage_id?: string };

function ScriptFields({ values, errors, stages }: { values: Values; errors: Record<string, string>; stages: StageChoice[] }) {
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField label="סוג" name="kind" defaultValue={values.kind ?? "script"} error={errors.kind}>
          {CALL_SCRIPT_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {CALL_SCRIPT_KIND_LABELS[kind]}
            </option>
          ))}
        </SelectField>
        <SelectField label="מוצג בשלב" name="stage_id" defaultValue={values.stage_id ?? ""} error={errors.stage_id}>
          <option value="">כל השלבים</option>
          {stages.map((stage) => (
            <option key={stage.id} value={stage.id}>
              {stage.label}
            </option>
          ))}
        </SelectField>
      </div>
      <TextField label="כותרת" name="title" required maxLength={CALL_SCRIPT_TITLE_MAX} autoComplete="off" defaultValue={values.title} error={errors.title} hint='למשל "פתיחת שיחה" או "זה יקר לי"' />
      <TextareaField label="הנוסח" name="body" required rows={6} maxLength={CALL_SCRIPT_BODY_MAX} defaultValue={values.body} error={errors.body} />
    </>
  );
}

/** One script on the settings page: its text, and (owners and admins) editing, switching off and removing it. */
export function CallScriptItem({ orgId, script, stages, editable }: { orgId: string; script: CallScript; stages: StageChoice[]; editable: boolean }) {
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [state, formAction] = useActionState<FormState, FormData>(async (prev, formData) => {
    const result = await updateCallScriptAction(orgId, script.id, prev, formData);
    if (result?.ok) setEditing(false);
    return result;
  }, null);
  const failure = state && !state.ok ? state : null;
  const stageLabel = script.stageId ? (stages.find((s) => s.id === script.stageId)?.label ?? "שלב") : "כל השלבים";

  if (editing) {
    return (
      <form action={formAction} className="space-y-4" noValidate aria-label={`עריכת ${script.title}`}>
        <FormError message={failure && !failure.fieldErrors ? failure.message : null} />
        <ScriptFields values={failure?.values ?? { kind: script.kind, title: script.title, body: script.body, stage_id: script.stageId ?? "" }} errors={failure?.fieldErrors ?? {}} stages={stages} />
        <div className="flex flex-wrap gap-2">
          <SubmitButton size="sm">שמירה</SubmitButton>
          <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
            ביטול
          </Button>
        </div>
      </form>
    );
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <h3 className="font-medium break-words">{script.title}</h3>
          <p className="flex flex-wrap gap-1.5">
            <Badge tone={script.kind === "script" ? "accent" : "neutral"}>{CALL_SCRIPT_KIND_LABELS[script.kind]}</Badge>
            <Badge>{stageLabel}</Badge>
            {script.isActive ? null : <Badge tone="warning">כבוי</Badge>}
          </p>
        </div>
        {editable ? (
          <div className="flex flex-wrap gap-2">
            <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>
              עריכה<span className="sr-only">: {script.title}</span>
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={pending}
              onClick={() =>
                startTransition(async () => {
                  setError(null);
                  const result = await setCallScriptActiveAction(orgId, script.id, !script.isActive);
                  if (!result.ok) setError(result.message);
                })
              }
            >
              {script.isActive ? "כיבוי" : "הפעלה"}
              <span className="sr-only">: {script.title}</span>
            </Button>
            <ActionButton
              action={deleteCallScriptAction.bind(null, orgId, script.id)}
              pendingText="מוחקים…"
              variant="danger-ghost"
              confirm={`למחוק את "${script.title}"?`}
              confirmLabel="מחיקה"
              srLabel={script.title}
            >
              מחיקה
            </ActionButton>
          </div>
        ) : null}
      </div>
      <p className="text-md whitespace-pre-line break-words text-ink-soft">{script.body}</p>
      <FormError message={error} />
      <FormNotice message={state?.ok ? (state.message ?? null) : null} />
    </div>
  );
}

/** A new script (owners and admins). */
export function NewCallScriptForm({ orgId, stages }: { orgId: string; stages: StageChoice[] }) {
  const [state, formAction] = useActionState<FormState, FormData>(createCallScriptAction.bind(null, orgId), null);
  const failure = state && !state.ok ? state : null;
  return (
    <form action={formAction} className="space-y-4" noValidate>
      <FormError message={failure && !failure.fieldErrors ? failure.message : null} />
      <ScriptFields values={failure?.values ?? {}} errors={failure?.fieldErrors ?? {}} stages={stages} />
      <SubmitButton pendingText="מוסיפים…">הוספה</SubmitButton>
      <FormNotice message={state?.ok ? (state.message ?? null) : null} />
    </form>
  );
}

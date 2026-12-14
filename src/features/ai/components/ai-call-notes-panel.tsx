"use client";

import { useState, useTransition } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { Checkbox, TextareaField } from "@/components/ui/field";
import { BoltIcon } from "@/components/ui/icons";
import { formatDate } from "@/lib/format";
import { DictationHint } from "@/features/activities/components/dictation-hint";

import { analyzeCallNotesAction, createCallTasksAction, saveCallSummaryAction, type CallNotesResult } from "../call-notes-actions";
import { AI_CALL_TEXTS, CALL_NOTES_MAX_CHARS, CALL_TASK_TYPE_LABELS } from "../call-notes-ai";
import { AI_EXTRACT_TEXTS, proposalHint } from "../extract-ai";
import type { AiRecordKind } from "../record-ai";
import { AI_RECORD_TEXTS, AI_TEXTS } from "../texts";
import { applyAiProposals, useAiDealStageMove, type AiDealContext } from "./ai-deal-stage-move";

// deal: the deal page's facts for a stage move (owner (737) ב); absent on a lead or contact
type Props = { orgId: string; kind: AiRecordKind; recordId: string; canEdit: boolean; deal?: AiDealContext };

/**
 * AIX-07 (owner (722) ב): the person pastes or dictates (the keyboard's microphone) what was said in a call or meeting;
 * the AI answers a summary, proposed tasks and proposed field values, all marked "הצעה של AI". Nothing is saved by itself:
 * the summary is saved as a note only on its button, only the ticked tasks are created (the person's own, linked to the
 * record), and only the ticked field values are written through AI-05's path (leads, contacts and deals, for who may
 * edit; a deal's stage through the stage's own move, owner (737) ב).
 */
export function AiCallNotesPanel({ orgId, kind, recordId, canEdit, deal }: Props) {
  const [text, setText] = useState("");
  const [answer, setAnswer] = useState<CallNotesResult | null>(null);
  const [summary, setSummary] = useState("");
  const [isPrivate, setIsPrivate] = useState(false);
  const [pickedTasks, setPickedTasks] = useState<Set<number>>(new Set());
  const [pickedFields, setPickedFields] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [summaryState, setSummaryState] = useState<{ saved: boolean; error: string | null }>({ saved: false, error: null });
  const [tasksState, setTasksState] = useState<{ done: string | null; error: string | null }>({ done: null, error: null });
  const [fieldsState, setFieldsState] = useState<{ done: string | null; error: string | null }>({ done: null, error: null });
  const [pending, startTransition] = useTransition();
  const [savingSummary, startSummary] = useTransition();
  const [creatingTasks, startTasks] = useTransition();
  const [applyingFields, startFields] = useTransition();
  const stageMove = useAiDealStageMove(orgId, recordId, deal);

  const proposals = answer?.withFields ? answer.proposals : [];

  function analyze() {
    setError(null);
    setNotice(null);
    stageMove.clearMoved();
    startTransition(async () => {
      const result = await analyzeCallNotesAction(orgId, kind, recordId, text);
      if (result.ok && result.data) {
        const data = result.data;
        setAnswer(data);
        setSummary(data.summary);
        setIsPrivate(data.private);
        setPickedTasks(new Set(data.tasks.map((_task, index) => index)));
        setPickedFields(new Set(data.proposals.filter((p) => p.checked).map((p) => p.key)));
        setSummaryState({ saved: false, error: null });
        setTasksState({ done: null, error: null });
        setFieldsState({ done: null, error: null });
        const notes = [data.trimmed ? AI_RECORD_TEXTS.trimmedNote : "", data.cut ? AI_TEXTS.cut : ""].filter(Boolean).join(" ");
        setNotice(notes || null);
      } else setError(result.ok ? AI_TEXTS.unavailable : result.message);
    });
  }

  function saveSummary() {
    if (summaryState.saved || summary.trim() === "") return;
    startSummary(async () => {
      const result = await saveCallSummaryAction(orgId, kind, recordId, summary, isPrivate);
      setSummaryState(result.ok ? { saved: true, error: null } : { saved: false, error: result.message });
    });
  }

  function createTasks() {
    if (!answer) return;
    const tasks = answer.tasks.filter((_task, index) => pickedTasks.has(index));
    if (tasks.length === 0) {
      setTasksState({ done: null, error: AI_CALL_TEXTS.nothingPicked });
      return;
    }
    startTasks(async () => {
      const result = await createCallTasksAction(orgId, kind, recordId, tasks);
      if (result.ok && result.data) {
        setTasksState({ done: AI_CALL_TEXTS.tasksCreated(result.data.created), error: null });
        setAnswer({ ...answer, tasks: answer.tasks.filter((_task, index) => !pickedTasks.has(index)) });
        setPickedTasks(new Set());
      } else setTasksState({ done: null, error: result.ok ? AI_CALL_TEXTS.tasksFailed : result.message });
    });
  }

  function applyFields() {
    if (!answer) return;
    stageMove.clearMoved();
    startFields(async () => {
      // a stage whose window (close window, required fields) opened stays proposed until that window saves (forgetField)
      const result = await applyAiProposals(orgId, kind, recordId, proposals, pickedFields, kind === "deal" ? stageMove.move : null, forgetField);
      setAnswer((current) => (current ? { ...current, proposals: current.proposals.filter((p) => !result.saved.includes(p.key)) } : current));
      setPickedFields((current) => new Set([...current].filter((key) => !result.saved.includes(key))));
      setFieldsState(result.ok ? { done: result.message, error: null } : { done: null, error: result.message });
    });
  }

  // a field proposal saved later, by the window its move opened
  function forgetField(key: string) {
    setAnswer((current) => (current ? { ...current, proposals: current.proposals.filter((p) => p.key !== key) } : current));
    setPickedFields((current) => new Set([...current].filter((k) => k !== key)));
  }

  const toggle = <T,>(set: Set<T>, value: T, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(value);
    else next.delete(value);
    return next;
  };

  return (
    <div className="space-y-3 border-t border-line pt-4">
      <h3 className="text-md font-medium">{AI_CALL_TEXTS.title}</h3>
      <p className="text-sm text-ink-soft">{AI_CALL_TEXTS.intro}</p>
      <TextareaField label={AI_CALL_TEXTS.paste} rows={4} maxLength={CALL_NOTES_MAX_CHARS} value={text} onChange={(event) => setText(event.target.value)} />
      <DictationHint />
      <Button variant="secondary" size="sm" onClick={analyze} loading={pending} disabled={pending || text.trim() === ""}>
        {pending ? null : <BoltIcon aria-hidden="true" className="size-4" />}
        {pending ? AI_CALL_TEXTS.pending : AI_CALL_TEXTS.button}
      </Button>
      <FormError message={error} />
      <FormNotice message={notice} />
      {stageMove.dialogs}
      <div aria-live="polite" className="space-y-4">
        {answer ? (
          <div className="space-y-4 rounded-md border border-line bg-canvas p-3">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="accent">{AI_CALL_TEXTS.badge}</Badge>
              <p className="text-sm text-ink-soft">{AI_CALL_TEXTS.check}</p>
            </div>

            {answer.summary !== "" ? (
              <section className="space-y-2" aria-label={AI_CALL_TEXTS.summaryTitle}>
                <TextareaField
                  label={AI_CALL_TEXTS.summaryTitle}
                  rows={4}
                  value={summary}
                  disabled={summaryState.saved || savingSummary}
                  onChange={(event) => setSummary(event.target.value)}
                />
                {summaryState.saved ? null : (
                  <>
                    <Checkbox label={AI_RECORD_TEXTS.privateNote} hint={answer.private ? AI_CALL_TEXTS.privateWhy : undefined} checked={isPrivate} onChange={(event) => setIsPrivate(event.target.checked)} disabled={savingSummary} />
                    <p className="text-sm text-ink-soft">{isPrivate ? AI_RECORD_TEXTS.privateSeenBy : AI_RECORD_TEXTS.publicSeenBy}</p>
                    <Button variant="ghost" size="sm" onClick={saveSummary} loading={savingSummary} disabled={savingSummary || summary.trim() === ""}>
                      {savingSummary ? AI_CALL_TEXTS.savingSummary : AI_CALL_TEXTS.saveSummary}
                    </Button>
                  </>
                )}
                <FormError message={summaryState.error} />
                <FormNotice message={summaryState.saved ? AI_CALL_TEXTS.savedSummary : null} />
              </section>
            ) : null}

            <section className="space-y-2">
              <h4 className="text-sm font-medium">{AI_CALL_TEXTS.tasksTitle}</h4>
              {answer.tasks.length === 0 ? (
                <p className="text-sm text-ink-soft">{AI_CALL_TEXTS.noTasks}</p>
              ) : (
                <>
                  <ul className="space-y-2">
                    {answer.tasks.map((task, index) => (
                      <li key={`${index}-${task.title}`} className="min-w-0 break-words">
                        <Checkbox
                          label={task.title}
                          hint={`${CALL_TASK_TYPE_LABELS[task.type]} · ${task.dueDate ? formatDate(task.dueDate) : AI_CALL_TEXTS.noDue}${task.moved ? `. ${task.moved}` : ""}`}
                          checked={pickedTasks.has(index)}
                          onChange={(event) => setPickedTasks((current) => toggle(current, index, event.target.checked))}
                          disabled={creatingTasks}
                        />
                      </li>
                    ))}
                  </ul>
                  <Button size="sm" onClick={createTasks} loading={creatingTasks} disabled={creatingTasks || pickedTasks.size === 0}>
                    {creatingTasks ? AI_CALL_TEXTS.creatingTasks : AI_CALL_TEXTS.createTasks}
                  </Button>
                </>
              )}
              <FormError message={tasksState.error} />
              <FormNotice message={tasksState.done} />
            </section>

            {canEdit && answer.withFields ? (
              <section className="space-y-2">
                <h4 className="text-sm font-medium">{AI_CALL_TEXTS.fieldsTitle}</h4>
                {proposals.length === 0 ? (
                  <p className="text-sm text-ink-soft">{AI_CALL_TEXTS.noFields}</p>
                ) : (
                  <>
                    <ul className="space-y-2">
                      {proposals.map((p) => (
                        <li key={p.key} className="min-w-0 break-words">
                          <Checkbox
                            label={`${p.label}: ${p.proposed}`}
                            hint={proposalHint(p)}
                            checked={pickedFields.has(p.key)}
                            onChange={(event) => setPickedFields((current) => toggle(current, p.key, event.target.checked))}
                            disabled={applyingFields}
                          />
                        </li>
                      ))}
                    </ul>
                    <Button size="sm" onClick={applyFields} loading={applyingFields} disabled={applyingFields || pickedFields.size === 0}>
                      {applyingFields ? AI_EXTRACT_TEXTS.applyPending : AI_EXTRACT_TEXTS.apply}
                    </Button>
                  </>
                )}
                <FormError message={fieldsState.error} />
                <FormNotice message={fieldsState.done ?? stageMove.moved} />
              </section>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

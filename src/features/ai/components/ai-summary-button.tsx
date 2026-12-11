"use client";

import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { BoltIcon } from "@/components/ui/icons";

import type { AiRecordKind } from "../record-ai";
import { saveSummaryNoteAction, summarizeRecordAction } from "../record-actions";
import { AI_RECORD_TEXTS, AI_TEXTS } from "../texts";

/**
 * AI-03: "סיכום AI" on a lead, contact or deal. The summary is shown here; pressing again asks for a new one (one credit
 * each). Owner's answer (702) ב: "שמירה כהערה" saves exactly the text shown as a note headed "סיכום AI", only on that
 * press and once per summary; nothing is saved by itself.
 */
export function AiSummaryButton({ orgId, kind, recordId }: { orgId: string; kind: AiRecordKind; recordId: string }) {
  const [answer, setAnswer] = useState<{ text: string; trimmed: boolean; cut: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [saving, startSaving] = useTransition();
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  function save() {
    if (!answer || saved) return;
    setSaveError(null);
    startSaving(async () => {
      const result = await saveSummaryNoteAction(orgId, kind, recordId, answer.text);
      if (result.ok) setSaved(true);
      else setSaveError(result.message);
    });
  }

  function run() {
    setError(null);
    setSaved(false);
    setSaveError(null);
    startTransition(async () => {
      const result = await summarizeRecordAction(orgId, kind, recordId);
      if (result.ok && result.data) setAnswer(result.data);
      else setError(result.ok ? AI_TEXTS.unavailable : result.message);
    });
  }

  return (
    <div className="space-y-3">
      <Button variant="secondary" size="sm" onClick={run} loading={pending} disabled={pending}>
        {pending ? null : <BoltIcon aria-hidden="true" className="size-4" />}
        {pending ? AI_RECORD_TEXTS.summaryPending : AI_RECORD_TEXTS.summaryButton}
      </Button>
      <FormError message={error} />
      <div aria-live="polite">
        {answer ? (
          <div className="space-y-2 rounded-md border border-line bg-canvas p-3">
            <p className="whitespace-pre-line break-words text-md">{answer.text}</p>
            <p className="text-sm text-ink-soft">
              {AI_RECORD_TEXTS.summaryNote}
              {answer.trimmed ? ` ${AI_RECORD_TEXTS.trimmedNote}` : ""}
              {answer.cut ? ` ${AI_TEXTS.cut}` : ""}
            </p>
            <div className="space-y-2">
              {saved ? null : (
                <Button variant="ghost" size="sm" onClick={save} loading={saving} disabled={saving || pending}>
                  {saving ? AI_RECORD_TEXTS.savingNote : AI_RECORD_TEXTS.saveAsNote}
                </Button>
              )}
              <FormError message={saveError} />
              <FormNotice message={saved ? AI_RECORD_TEXTS.savedNote : null} />
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

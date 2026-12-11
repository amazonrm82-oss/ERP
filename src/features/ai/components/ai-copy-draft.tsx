"use client";

import { useId, useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { TextareaField, TextField } from "@/components/ui/field";
import { BoltIcon } from "@/components/ui/icons";

import { draftMessageAction } from "../draft-actions";
import { AI_DRAFT_INSTRUCTION_MAX, AI_DRAFT_TEXTS } from "../draft-ai";
import type { AiRecordKind } from "../record-ai";
import type { AiTone } from "../tone";
import { AI_TEXTS } from "../texts";

import { AiTonePick, toneArg } from "./ai-tone-pick";

// defaultTone (709 ב): the business's tone, preselected
type Props = { orgId: string; kind: AiRecordKind; recordId: string; channel: "email" | "sms"; defaultTone?: AiTone | null };

/**
 * AI-04, owner's answer (704) ב: "ניסוח עם AI" beside the card's email and SMS sends. The draft (an email's with a suggested
 * subject) is shown read-only with a copy button, for the person to paste into their own mail program or phone. Nothing
 * is sent or saved: the card's sends stay template-only.
 */
export function AiCopyDraft({ orgId, kind, recordId, channel, defaultTone = null }: Props) {
  const [open, setOpen] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [tone, setTone] = useState<AiTone | "">(defaultTone ?? "");
  const [draft, setDraft] = useState<{ subject: string | null; text: string; cut: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const panelId = useId();

  function run() {
    setError(null);
    setCopied(null);
    startTransition(async () => {
      const result = await draftMessageAction(orgId, kind, recordId, channel, instruction, { withSubject: channel === "email", tone: toneArg(tone) });
      if (result.ok && result.data) setDraft({ subject: result.data.subject, text: result.data.text, cut: result.data.cut });
      else setError(result.ok ? AI_TEXTS.unavailable : result.message);
    });
  }

  async function copy(text: string, what: string) {
    setError(null);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
    } catch {
      setError(AI_DRAFT_TEXTS.copyFailed);
    }
  }

  return (
    <div className="space-y-2 border-t border-line pt-3">
      <Button variant="ghost" size="sm" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-controls={panelId}>
        <BoltIcon aria-hidden="true" className="size-4" />
        {AI_DRAFT_TEXTS.button}
      </Button>
      <div id={panelId} hidden={!open} className="space-y-3 rounded-md border border-line p-3">
        <p className="text-sm text-ink-soft">{AI_DRAFT_TEXTS.copyIntro}</p>
        <AiTonePick value={tone} onChange={setTone} disabled={pending} />
        <TextareaField
          label={AI_DRAFT_TEXTS.instruction}
          rows={2}
          maxLength={AI_DRAFT_INSTRUCTION_MAX}
          value={instruction}
          onChange={(event) => setInstruction(event.target.value)}
          hint={AI_DRAFT_TEXTS.instructionHint}
        />
        <Button variant="secondary" size="sm" onClick={run} loading={pending} disabled={pending}>
          {pending ? AI_DRAFT_TEXTS.pending : AI_DRAFT_TEXTS.submit}
        </Button>
        <FormError message={error} />
        <div aria-live="polite" className="space-y-3">
          {draft ? (
            <>
              <p className="text-sm text-ink-soft">{draft.cut ? `${AI_DRAFT_TEXTS.copyDone} ${AI_TEXTS.cut}` : AI_DRAFT_TEXTS.copyDone}</p>
              {draft.subject !== null ? (
                <div className="space-y-1">
                  <TextField label={AI_DRAFT_TEXTS.subject} readOnly value={draft.subject} />
                  <Button variant="ghost" size="sm" onClick={() => void copy(draft.subject ?? "", "subject")}>
                    {AI_DRAFT_TEXTS.copySubject}
                  </Button>
                </div>
              ) : null}
              <div className="space-y-1">
                <TextareaField label={AI_DRAFT_TEXTS.body} readOnly value={draft.text} rows={channel === "sms" ? 4 : 8} />
                <Button variant="ghost" size="sm" onClick={() => void copy(draft.text, "body")}>
                  {AI_DRAFT_TEXTS.copy}
                </Button>
              </div>
              <FormNotice message={copied ? AI_DRAFT_TEXTS.copied : null} />
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}

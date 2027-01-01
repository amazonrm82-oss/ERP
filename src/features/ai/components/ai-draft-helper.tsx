"use client";

import { useId, useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { FormError } from "@/components/ui/feedback";
import { TextareaField } from "@/components/ui/field";
import { BoltIcon } from "@/components/ui/icons";

import { draftMessageAction } from "../draft-actions";
import { replyDraftAction } from "../reply-actions";
import { AI_REPLY_TEXTS } from "../reply-ai";
import { AI_DRAFT_INSTRUCTION_MAX, AI_DRAFT_TEXTS, type AiDraftChannel } from "../draft-ai";
import type { AiRecordKind } from "../record-ai";
import type { AiTone } from "../tone";
import { AI_TEXTS } from "../texts";

import { AiTonePick, toneArg } from "./ai-tone-pick";

// AI-04 (709 ב): `tone` = the business's tone, preselected in the draft window
export type AiDraftTarget = { kind: AiRecordKind; recordId: string; tone?: AiTone | null };

type Props = AiDraftTarget & {
  orgId: string;
  channel: AiDraftChannel;
  // the draft goes into the send window's own text box, which the person edits and sends through the existing path
  onDraft: (text: string) => void;
};

/**
 * AI-04: "ניסוח עם AI" inside a send window. The person writes what the message should say; the draft (in the
 * business's tone) replaces the window's text, and nothing is sent until the person sends it themselves. In a lead's or
 * contact's WhatsApp window (AIX-05) a second button drafts a reply to the customer's latest messages from the business's
 * own knowledge text, into the same text box.
 */
export function AiDraftHelper({ orgId, kind, recordId, tone: businessTone = null, channel, onDraft }: Props) {
  const [open, setOpen] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [tone, setTone] = useState<AiTone | "">(businessTone ?? "");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [replying, startReply] = useTransition();
  const panelId = useId();
  // AIX-05 (owner 1141 ב): a lead's or contact's WhatsApp window also offers a DRAFT reply to the customer's latest messages
  const offersReply = channel === "whatsapp" && kind !== "deal";

  function reply() {
    setError(null);
    setNotice(null);
    startReply(async () => {
      const result = await replyDraftAction(orgId, kind, recordId, { tone: toneArg(tone) });
      if (result.ok && result.data) {
        onDraft(result.data.text);
        const parts: string[] = [AI_REPLY_TEXTS.done];
        if (result.data.noKnowledge) parts.push(AI_REPLY_TEXTS.noKnowledge);
        if (result.data.cut) parts.push(AI_TEXTS.cut);
        setNotice(parts.join(" "));
      } else setError(result.ok ? AI_TEXTS.unavailable : result.message);
    });
  }

  function run() {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const result = await draftMessageAction(orgId, kind, recordId, channel, instruction, { tone: toneArg(tone) });
      if (result.ok && result.data) {
        onDraft(result.data.text);
        setNotice(result.data.cut ? `${AI_DRAFT_TEXTS.done} ${AI_TEXTS.cut}` : AI_DRAFT_TEXTS.done);
      } else setError(result.ok ? AI_TEXTS.unavailable : result.message);
    });
  }

  return (
    <div className="space-y-2">
      <Button variant="ghost" size="sm" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-controls={panelId}>
        <BoltIcon aria-hidden="true" className="size-4" />
        {AI_DRAFT_TEXTS.button}
      </Button>
      <div id={panelId} hidden={!open} className="space-y-2 rounded-md border border-line p-3">
        <AiTonePick value={tone} onChange={setTone} disabled={pending} />
        <TextareaField
          label={AI_DRAFT_TEXTS.instruction}
          rows={2}
          maxLength={AI_DRAFT_INSTRUCTION_MAX}
          value={instruction}
          onChange={(event) => setInstruction(event.target.value)}
          hint={AI_DRAFT_TEXTS.instructionHint}
        />
        <FormError message={error} />
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" onClick={run} loading={pending} disabled={pending || replying}>
            {pending ? AI_DRAFT_TEXTS.pending : AI_DRAFT_TEXTS.submit}
          </Button>
          {offersReply ? (
            <Button variant="secondary" size="sm" onClick={reply} loading={replying} disabled={pending || replying}>
              {replying ? AI_REPLY_TEXTS.pending : AI_REPLY_TEXTS.button}
            </Button>
          ) : null}
        </div>
        <p role="status" className="text-sm text-ink-soft">
          {notice ?? ""}
        </p>
      </div>
    </div>
  );
}

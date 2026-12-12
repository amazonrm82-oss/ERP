"use client";

import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { FormError } from "@/components/ui/feedback";
import { TextareaField } from "@/components/ui/field";
import { BoltIcon } from "@/components/ui/icons";

import { draftAutomationFromSentenceAction } from "../ai-draft-actions";
import { AIX04_SENTENCE_MAX, AIX04_TEXTS } from "../ai-draft";
import type { BuilderInitial } from "../convert";
import type { Lookups } from "../queries";

import { RuleBuilder } from "./rule-builder";

type Draft = { initial: BuilderInitial; notes: string[]; cut?: boolean };

/** AIX-04: the banner over a builder that starts from an AI draft, with what did not go into the draft. */
export function AiDraftBanner({ notes, cut }: { notes: string[]; cut: boolean }) {
  return (
    <div role="status" className="space-y-2 rounded-md border border-warning bg-warning-soft p-3 text-sm">
      <p className="font-medium">{AIX04_TEXTS.banner}</p>
      {cut ? <p>{AIX04_TEXTS.cut}</p> : null}
      {notes.length > 0 ? (
        <div>
          <p className="font-medium">{AIX04_TEXTS.notesTitle}</p>
          <ul className="list-disc space-y-1 ps-5">
            {notes.map((note) => (
              <li key={note} className="min-w-0 break-words">
                {note}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

type Props = {
  orgId: string;
  lookups: Lookups;
  // null = AI is not offered on this page; a string = AI is not open yet (the line says when)
  ai: "on" | { notYet: string } | null;
};

/**
 * AIX-04: the new-automation page: one sentence turned into a draft by AI (when offered), and the builder, which opens
 * filled with the draft. A new draft replaces the builder's values; nothing is saved until the person saves.
 */
export function NewAutomationBuilder({ orgId, lookups, ai }: Props) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [round, setRound] = useState(0);
  const [sentence, setSentence] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function makeDraft() {
    setError(null);
    startTransition(async () => {
      const result = await draftAutomationFromSentenceAction(orgId, sentence);
      if (result.ok && result.data) {
        setDraft({ initial: result.data.initial, notes: result.data.notes, cut: result.data.cut });
        setRound((n) => n + 1);
      } else setError(result.ok ? AIX04_TEXTS.noTrigger : result.message);
    });
  }

  return (
    <div className="space-y-5">
      {ai ? (
        <Card aria-labelledby="ai-draft-title">
          <CardHeader id="ai-draft-title" title={AIX04_TEXTS.title} />
          <CardBody className="space-y-3">
            {ai === "on" ? (
              <>
                <p className="text-sm text-ink-soft">{AIX04_TEXTS.intro}</p>
                <TextareaField
                  label={AIX04_TEXTS.label}
                  rows={2}
                  maxLength={AIX04_SENTENCE_MAX}
                  placeholder={AIX04_TEXTS.placeholder}
                  value={sentence}
                  onChange={(event) => setSentence(event.target.value)}
                />
                <Button variant="secondary" size="sm" onClick={makeDraft} loading={pending} disabled={pending || sentence.trim() === ""}>
                  {pending ? null : <BoltIcon aria-hidden="true" className="size-4" />}
                  {pending ? AIX04_TEXTS.pending : AIX04_TEXTS.button}
                </Button>
                <FormError message={error} />
              </>
            ) : (
              <p role="status" className="text-sm text-ink-soft">
                {ai.notYet}
              </p>
            )}
          </CardBody>
        </Card>
      ) : null}
      <RuleBuilder key={round} orgId={orgId} lookups={lookups} aiDraft={draft ?? undefined} />
    </div>
  );
}

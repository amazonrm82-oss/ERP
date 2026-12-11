"use client";

import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { Checkbox, SelectField, TextareaField } from "@/components/ui/field";
import { BoltIcon } from "@/components/ui/icons";

import { applyExtractedFieldsAction, extractFieldsAction } from "../extract-actions";
import { AI_EXTRACT_TEXTS, type AiExtractKind, type ExtractProposal } from "../extract-ai";
import { AI_RECORD_TEXTS, AI_TEXTS } from "../texts";

export type NoteChoice = { id: string; label: string };

type Props = { orgId: string; kind: AiExtractKind; recordId: string; notes: NoteChoice[] };

const SOURCE_MAX = 20_000;

/**
 * AI-05: field values proposed from a pasted message or one of the record's notes. Each proposal shows what the field
 * holds now and what is proposed; a field that is empty starts ticked, a filled one does not, and a phone or email that
 * would replace the record's own carries a warning. Only the ticked ones are saved, through the record's ordinary update.
 */
export function AiExtractPanel({ orgId, kind, recordId, notes }: Props) {
  const [text, setText] = useState("");
  const [noteId, setNoteId] = useState("");
  const [proposals, setProposals] = useState<ExtractProposal[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [saving, startSaving] = useTransition();

  function propose() {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const result = await extractFieldsAction(orgId, kind, recordId, noteId ? { noteId } : { text });
      if (result.ok && result.data) {
        setProposals(result.data.proposals);
        setPicked(new Set(result.data.proposals.filter((p) => p.checked).map((p) => p.key)));
        if (result.data.trimmed) setNotice(AI_RECORD_TEXTS.trimmedNote);
      } else setError(result.ok ? AI_TEXTS.unavailable : result.message);
    });
  }

  function apply() {
    if (!proposals) return;
    const values = Object.fromEntries(proposals.filter((p) => picked.has(p.key)).map((p) => [p.key, p.proposed]));
    setError(null);
    setNotice(null);
    startSaving(async () => {
      const result = await applyExtractedFieldsAction(orgId, kind, recordId, values);
      if (result.ok) {
        setProposals(null);
        setPicked(new Set());
        setText("");
        setNoteId("");
        setNotice(result.message ?? AI_EXTRACT_TEXTS.saved);
      } else setError(result.message);
    });
  }

  function toggle(key: string, on: boolean) {
    setPicked((current) => {
      const next = new Set(current);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  const ready = noteId !== "" || text.trim() !== "";

  return (
    <div className="space-y-3 border-t border-line pt-4">
      <h3 className="text-md font-medium">{AI_EXTRACT_TEXTS.title}</h3>
      <p className="text-sm text-ink-soft">{AI_EXTRACT_TEXTS.intro}</p>
      <TextareaField
        label={AI_EXTRACT_TEXTS.paste}
        rows={3}
        maxLength={SOURCE_MAX}
        value={text}
        disabled={noteId !== ""}
        onChange={(event) => setText(event.target.value)}
      />
      {notes.length > 0 ? (
        <SelectField label={AI_EXTRACT_TEXTS.fromNote} value={noteId} onChange={(event) => setNoteId(event.target.value)}>
          <option value="">{AI_EXTRACT_TEXTS.noNote}</option>
          {notes.map((note) => (
            <option key={note.id} value={note.id}>
              {note.label}
            </option>
          ))}
        </SelectField>
      ) : null}
      <Button variant="secondary" size="sm" onClick={propose} loading={pending} disabled={pending || !ready}>
        {pending ? null : <BoltIcon aria-hidden="true" className="size-4" />}
        {pending ? AI_EXTRACT_TEXTS.pending : AI_EXTRACT_TEXTS.button}
      </Button>
      <FormError message={error} />
      <FormNotice message={notice} />
      <div aria-live="polite" className="space-y-3">
        {proposals && proposals.length === 0 ? <p className="text-sm text-ink-soft">{AI_EXTRACT_TEXTS.none}</p> : null}
        {proposals && proposals.length > 0 ? (
          <>
            <ul className="space-y-2">
              {proposals.map((p) => (
                <li key={p.key} className="min-w-0 break-words">
                  <Checkbox
                    label={`${p.label}: ${p.proposed}`}
                    hint={`עכשיו: ${p.current || AI_EXTRACT_TEXTS.emptyNow}${p.replacesContact ? `. ${AI_EXTRACT_TEXTS.replacesContact}` : ""}`}
                    checked={picked.has(p.key)}
                    onChange={(event) => toggle(p.key, event.target.checked)}
                  />
                </li>
              ))}
            </ul>
            <Button size="sm" onClick={apply} loading={saving} disabled={saving || picked.size === 0}>
              {saving ? AI_EXTRACT_TEXTS.applyPending : AI_EXTRACT_TEXTS.apply}
            </Button>
          </>
        ) : null}
      </div>
    </div>
  );
}

"use client";

import { useRouter } from "next/navigation";
import { useActionState, useId, useRef, useState } from "react";

import { FormError } from "@/components/ui/feedback";
import { UploadIcon } from "@/components/ui/icons";
import { Checkbox, SelectField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { MentionCandidate } from "@/features/mentions/token";
import { ACCEPT } from "@/features/files/types";
import { uploadFiles } from "@/features/files/upload-client";
import type { FormState } from "@/lib/action-result";

import { addNoteAction } from "../actions";
import { defaultLogChoice, logChoices, type LogChoice } from "@/features/activity-types/types";

import { PRIVATE_NOTE_HINT, type TimelineSubject } from "../schema";
import { DictationHint } from "./dictation-hint";
import { NoteEditor } from "./note-editor";

type Props = {
  orgId: string;
  subject: TimelineSubject;
  mentions?: MentionCandidate[];
  // TASK-08: the business's types (logChoices); without them, the six base kinds
  choices?: LogChoice[];
};

const BASE_CHOICES = logChoices([]);

export function NoteForm({ orgId, subject, mentions, choices = BASE_CHOICES }: Props) {
  const startOn = defaultLogChoice(choices);
  const router = useRouter();
  const fileInputId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  // REC-07: files to attach, kept apart from the form (the input has no name, so they never go to the action)
  const [files, setFiles] = useState<File[]>([]);
  const [uploadErrors, setUploadErrors] = useState<string[]>([]);
  const [state, formAction] = useActionState<FormState<{ id: string }>, FormData>(async (prev, formData) => {
    const result = await addNoteAction(orgId, subject, prev, formData);
    if (result?.ok && result.data && files.length > 0) {
      // the note is saved first; then each file is uploaded onto it
      setUploadErrors(await uploadFiles(orgId, subject, files, { activityId: result.data.id }));
      setFiles([]);
      if (fileInput.current) fileInput.current.value = "";
      router.refresh();
    }
    return result;
  }, null);
  const failure = state && !state.ok ? state : null;

  return (
    // After a successful save React resets the form, which clears the textarea.
    <form action={formAction} className="space-y-3">
      <SelectField
        key={`type-${failure?.values?.type ?? startOn}`}
        label="סוג הפעילות"
        name="type"
        defaultValue={failure?.values?.type ?? startOn}
        error={failure?.fieldErrors?.type}
        className="max-w-48"
      >
        {choices.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </SelectField>
      <NoteEditor
        label="תיעוד"
        name="body"
        rows={3}
        maxLength={5000}
        placeholder="מה סוכם? מה הצעד הבא?"
        defaultValue={failure?.values?.body}
        error={failure?.fieldErrors?.body}
        mentions={mentions}
      />
      {/* AI-06 (706) ג: the keyboard's microphone, on touch screens only */}
      <DictationHint />
      {/* GAP-05: a note only; the database refuses a private call or meeting */}
      <Checkbox
        key={`private-${failure?.values?.private ?? ""}`}
        name="private"
        label="הערה פרטית"
        hint={PRIVATE_NOTE_HINT}
        defaultChecked={failure?.values?.private === "on"}
      />
      {failure?.fieldErrors?.private ? <FormError message={failure.fieldErrors.private} /> : null}
      {/* REC-07: files on the entry, seen by whoever sees the entry */}
      <div>
        {/* issue #30 (owner (1077) א): a styled "צירוף קבצים" button instead of the browser's own file field; the input
            itself stays (hidden to the eye, reached by the keyboard), and the chosen files' names are listed under it */}
        <label
          htmlFor={fileInputId}
          className="inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-md border border-line-strong bg-surface px-3 text-sm font-medium text-ink hover:bg-canvas has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent"
        >
          <UploadIcon className="size-4 text-accent" />
          צירוף קבצים
          <input
            ref={fileInput}
            id={fileInputId}
            type="file"
            multiple
            accept={ACCEPT}
            onChange={(e) => setFiles(Array.from(e.target.files ?? []))}
            className="sr-only"
          />
        </label>
        {files.length > 0 ? (
          <ul className="mt-1.5 space-y-0.5 text-sm text-ink-soft">
            {files.map((file, index) => (
              <li key={`${index}-${file.name}`} dir="auto" className="break-all">
                {file.name}
              </li>
            ))}
          </ul>
        ) : null}
        <p className="mt-1 text-xs text-ink-soft">עד 25 MB לקובץ. הקבצים מוצגים גם בכרטיס הקבצים של הרשומה.</p>
      </div>
      {failure && !failure.fieldErrors ? <FormError message={failure.message} /> : null}
      {uploadErrors.length ? (
        <ul role="alert" className="space-y-1 text-sm text-danger">
          {uploadErrors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      ) : null}
      <SubmitButton size="sm">הוספה לציר הזמן</SubmitButton>
    </form>
  );
}

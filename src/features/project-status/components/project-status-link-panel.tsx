"use client";

import { useRouter } from "next/navigation";
import { useActionState, useId, useState } from "react";

import { Button, buttonClasses } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { Input, Label, TextareaField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";
import { submitWith } from "@/lib/use-submit";

import { createProjectStatusLinkAction, revokeProjectStatusLinkAction, updateCustomerNoteAction } from "../link-actions";
import { CUSTOMER_NOTE_MAX, projectStatusWhatsappHref } from "../public";

type Props = {
  orgId: string;
  projectId: string;
  projectName: string;
  businessName: string;
  active: boolean;
  // a link is on but does not open now (the plan lost the key, the public pages are closed): it can still be turned off
  exists: boolean;
  createdText: string;
  note: string;
  noteText: string;
};

/**
 * PRJ-07: the customer's status link of a project and the short update the customer reads there. The link is shown once,
 * right after it is made (only its hash is kept); a new link replaces it, or it is turned off.
 */
export function ProjectStatusLinkPanel({ orgId, projectId, projectName, businessName, active, exists, createdText, note, noteText }: Props) {
  const router = useRouter();
  const inputId = useId();
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [state, formAction, pending] = useActionState<FormState, FormData>(updateCustomerNoteAction.bind(null, orgId, projectId), null);
  const failure = state && !state.ok ? state : null;

  async function create() {
    setError(null);
    setCopied(false);
    const result = await createProjectStatusLinkAction(orgId, projectId);
    if (!result.ok) return result;
    setUrl(result.data?.url ?? null);
    return { ok: true as const };
  }

  async function createFirst() {
    setBusy(true);
    const result = await create();
    setBusy(false);
    if (!result.ok) setError(result.message);
  }

  async function copy(text: string) {
    setError(null);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setError("ההעתקה לא הצליחה. סמנו את הקישור והעתיקו ידנית.");
    }
  }

  const revoke = (
    <ConfirmButton
      size="sm"
      title="לבטל את הקישור?"
      description="הלקוח לא יוכל לפתוח את עדכון הפרויקט מהקישור הזה, והפרויקט לא יופיע בפורטל הלקוח."
      confirmLabel="ביטול הקישור"
      action={revokeProjectStatusLinkAction.bind(null, orgId, projectId)}
      onDone={() => router.refresh()}
    >
      ביטול הקישור
    </ConfirmButton>
  );

  return (
    <div className="space-y-4">
      <form onSubmit={submitWith(formAction)} className="space-y-3" noValidate>
        <FormNotice message={state?.ok ? (state.message ?? null) : null} />
        <TextareaField
          label="עדכון ללקוח"
          name="customer_status_note"
          rows={3}
          maxLength={CUSTOMER_NOTE_MAX}
          defaultValue={failure?.values?.customer_status_note ?? note}
          error={failure?.fieldErrors?.customer_status_note}
          hint={noteText || "הלקוח רואה את השלב, ההתקדמות, התאריכים ואת העדכון הזה. לא את התיאור הפנימי, המשימות או העלויות."}
        />
        {failure && !failure.fieldErrors ? <FormError message={failure.message} /> : null}
        <SubmitButton pending={pending} variant="secondary">
          שמירת העדכון
        </SubmitButton>
      </form>

      {url ? (
        <div className="space-y-3">
          <Label htmlFor={inputId}>הקישור לעדכון הפרויקט</Label>
          <Input id={inputId} dir="ltr" readOnly value={url} onFocus={(event) => event.currentTarget.select()} className="font-mono text-sm" />
          <p className="text-sm text-ink-soft">הקישור מוצג רק עכשיו. שלחו אותו ללקוח: מי שיש לו את הקישור רואה את מצב הפרויקט.</p>
          <div className="flex flex-wrap gap-2">
            <a className={buttonClasses("secondary", "sm")} href={projectStatusWhatsappHref(url, businessName, projectName)} target="_blank" rel="noopener noreferrer">
              שליחה ב-WhatsApp
              <span className="sr-only"> (נפתח בחלון חדש)</span>
            </a>
            <Button size="sm" variant="secondary" onClick={() => void copy(url)}>
              {copied ? "הועתק" : "העתקת הקישור"}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setUrl(null);
                router.refresh();
              }}
            >
              סיום
            </Button>
          </div>
        </div>
      ) : active ? (
        <div className="space-y-3">
          <p className="text-sm">ללקוח יש קישור פעיל לעדכון הפרויקט{createdText ? ` מאז ${createdText}` : ""}.</p>
          <div className="flex flex-wrap gap-2">
            <ConfirmButton
              variant="secondary"
              size="sm"
              title="ליצור קישור חדש?"
              description="הקישור הקודם יפסיק לעבוד מיד."
              confirmLabel="יצירת קישור חדש"
              action={create}
            >
              קישור חדש
            </ConfirmButton>
            {revoke}
          </div>
        </div>
      ) : exists ? (
        <div className="space-y-3">
          <p className="text-sm">לפרויקט יש קישור ללקוח, אבל הוא לא נפתח כרגע.</p>
          <div className="flex flex-wrap gap-2">{revoke}</div>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-sm">קישור שהלקוח פותח בלי להירשם, ורואה בו את מצב הפרויקט.</p>
          <Button size="sm" variant="secondary" onClick={() => void createFirst()} loading={busy}>
            יצירת קישור ללקוח
          </Button>
        </div>
      )}
      <FormError message={error} />
    </div>
  );
}

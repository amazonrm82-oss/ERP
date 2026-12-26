"use client";

import { useRouter } from "next/navigation";
import { useActionState, useState, useTransition } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { TextareaField, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { addCannedReplyAction, deleteCannedReplyAction, setCannedReplyActiveAction, updateCannedReplyAction } from "../reply-actions";

type Reply = { id: string; name: string; body: string; isActive: boolean };

function ReplyRow({ orgId, reply }: { orgId: string; reply: Reply }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();

  function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    setError(null);
    startTransition(async () => {
      const result = await updateCannedReplyAction(orgId, reply.id, null, formData);
      if (result && !result.ok) {
        setFieldErrors(result.fieldErrors ?? {});
        setError(result.fieldErrors ? null : result.message);
        return;
      }
      setFieldErrors({});
      setEditing(false);
      router.refresh();
    });
  }

  function toggle() {
    setError(null);
    startTransition(async () => {
      const result = await setCannedReplyActiveAction(orgId, reply.id, !reply.isActive);
      if (!result.ok) setError(result.message);
      else router.refresh();
    });
  }

  return (
    <li className="space-y-2 py-3">
      {editing ? (
        <form onSubmit={save} className="space-y-2" noValidate>
          <TextField label="שם" name="name" required maxLength={80} defaultValue={reply.name} error={fieldErrors.name} />
          <TextareaField label="נוסח" name="body" required maxLength={2000} rows={3} defaultValue={reply.body} error={fieldErrors.body} />
          <div className="flex flex-wrap gap-2">
            <SubmitButton size="sm" pending={pending}>
              שמירה
            </SubmitButton>
            <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
              ביטול
            </Button>
          </div>
        </form>
      ) : (
        <>
          <p className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-ink">{reply.name}</span>
            {!reply.isActive ? <Badge tone="warning">מוסתרת</Badge> : null}
          </p>
          <p className="whitespace-pre-line text-sm text-ink-soft">{reply.body}</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>
              עריכה
            </Button>
            <Button variant="ghost" size="sm" disabled={pending} onClick={toggle}>
              {reply.isActive ? "הסתרה" : "החזרה לרשימה"}
            </Button>
            <ConfirmButton
              title={`למחוק את התגובה "${reply.name}"?`}
              confirmLabel="מחיקה"
              action={() => deleteCannedReplyAction(orgId, reply.id)}
              onDone={() => router.refresh()}
            >
              מחיקה
            </ConfirmButton>
          </div>
        </>
      )}
      <FormError message={error} />
    </li>
  );
}

/** TKT-04: the canned replies (a managed list; owners and admins change it, everyone uses it on a ticket). */
export function CannedRepliesSettings({ orgId, replies, editable }: { orgId: string; replies: Reply[]; editable: boolean }) {
  const [state, formAction] = useActionState<FormState, FormData>(addCannedReplyAction.bind(null, orgId), null);
  const failed = state && !state.ok ? state : null;
  if (!editable) {
    return (
      <ul className="divide-y divide-line">
        {replies.map((r) => (
          <li key={r.id} className="py-3">
            <p className="font-medium text-ink">{r.name}</p>
            <p className="whitespace-pre-line text-sm text-ink-soft">{r.body}</p>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <div className="space-y-3">
      <ul className="divide-y divide-line">
        {replies.map((r) => (
          <ReplyRow key={r.id} orgId={orgId} reply={r} />
        ))}
      </ul>
      <form action={formAction} className="space-y-2" noValidate>
        <p className="font-medium text-ink">תגובה חדשה</p>
        <TextField label="שם" name="name" required maxLength={80} autoComplete="off" defaultValue={failed?.values?.name ?? ""} error={failed?.fieldErrors?.name} />
        <TextareaField label="נוסח" name="body" required maxLength={2000} rows={3} defaultValue={failed?.values?.body ?? ""} error={failed?.fieldErrors?.body} />
        <SubmitButton size="sm">הוספה</SubmitButton>
        <FormError message={failed?.message ?? null} />
        <FormNotice message={state?.ok ? (state.message ?? null) : null} />
      </form>
    </div>
  );
}

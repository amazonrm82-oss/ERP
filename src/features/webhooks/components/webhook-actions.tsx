"use client";

import { useRouter } from "next/navigation";
import { useActionState, useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { Dialog } from "@/components/ui/dialog";
import { FormError } from "@/components/ui/feedback";
import { SubmitButton } from "@/components/ui/submit-button";
import { useToast } from "@/components/ui/toast";
import type { FormState } from "@/lib/action-result";
import { submitWith } from "@/lib/use-submit";

import { deleteWebhookAction, rotateWebhookSecretAction, setWebhookActiveAction, testWebhookAction, updateWebhookAction } from "../actions";
import type { Webhook } from "../model";
import { SecretReveal } from "./secret-reveal";
import { WebhookFields } from "./webhook-fields";

type Props = { orgId: string; webhook: Webhook; canWrite: boolean };

/** API-04: what an owner or admin does with one webhook: test, change, switch on or off, replace the secret, delete. */
export function WebhookActions({ orgId, webhook, canWrite }: Props) {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const [editing, setEditing] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function run(action: () => Promise<{ ok: boolean; message?: string }>, done?: string) {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (!result.ok) {
        setError(result.message ?? "הפעולה לא הצליחה. נסו שוב.");
        return;
      }
      if (done || result.message) toast(result.message ?? done ?? "", "success");
      router.refresh();
    });
  }

  if (secret) return <SecretReveal secret={secret} onDone={() => setSecret(null)} />;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {canWrite ? (
          <Button size="sm" variant="secondary" loading={pending} onClick={() => run(() => testWebhookAction(orgId, webhook.id))}>
            שליחת בדיקה
          </Button>
        ) : null}
        {canWrite ? (
          <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
            עריכה
          </Button>
        ) : null}
        {webhook.isActive ? (
          <Button size="sm" variant="ghost" loading={pending} onClick={() => run(() => setWebhookActiveAction(orgId, webhook.id, false), "הכתובת כובתה.")}>
            כיבוי
          </Button>
        ) : canWrite ? (
          <Button size="sm" variant="ghost" loading={pending} onClick={() => run(() => setWebhookActiveAction(orgId, webhook.id, true), "הכתובת הופעלה.")}>
            הפעלה
          </Button>
        ) : null}
        {canWrite ? (
          <ConfirmButton
            variant="secondary"
            title={`להחליף את הסוד של "${webhook.name}"?`}
            description="הסוד הישן יפסיק לעבוד מיד. אירועים שיישלחו מעכשיו ייחתמו בסוד החדש, ויש לעדכן אותו במערכת שמקבלת אותם."
            confirmLabel="החלפת הסוד"
            action={async () => {
              const result = await rotateWebhookSecretAction(orgId, webhook.id);
              if (result.ok && result.data) setSecret(result.data.secret);
              return result.ok ? { ok: true } : result;
            }}
            onDone={() => router.refresh()}
          >
            החלפת סוד
          </ConfirmButton>
        ) : null}
        <ConfirmButton
          title={`למחוק את "${webhook.name}"?`}
          description="לא יישלחו אליה יותר אירועים, וגם יומן המשלוחים שלה יימחק."
          confirmLabel="מחיקה"
          action={deleteWebhookAction.bind(null, orgId, webhook.id)}
          onDone={() => router.refresh()}
        >
          מחיקה
        </ConfirmButton>
      </div>
      <FormError message={error} />
      {editing ? <EditWebhookDialog orgId={orgId} webhook={webhook} onClose={() => setEditing(false)} /> : null}
    </div>
  );
}

function EditWebhookDialog({ orgId, webhook, onClose }: { orgId: string; webhook: Webhook; onClose: () => void }) {
  const router = useRouter();
  const [state, dispatch, pending] = useActionState<FormState, FormData>(async (prev, formData) => {
    const result = await updateWebhookAction(orgId, webhook.id, prev, formData);
    if (result?.ok) {
      router.refresh();
      onClose();
    }
    return result;
  }, null);
  const failure = state && !state.ok ? state : null;
  const errors = failure?.fieldErrors;
  return (
    <Dialog open onClose={onClose} title={`עריכת "${webhook.name}"`}>
      <form onSubmit={submitWith(dispatch)} className="space-y-4" noValidate>
        <WebhookFields name={webhook.name} url={webhook.url} events={webhook.events} errors={errors} />
        <SubmitButton pending={pending} pendingText="שומרים…">
          שמירה
        </SubmitButton>
        <FormError message={errors?.name || errors?.url || errors?.events ? null : failure?.message} />
      </form>
    </Dialog>
  );
}

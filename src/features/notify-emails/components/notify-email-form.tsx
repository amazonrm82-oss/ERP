"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { Checkbox } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { saveNotifyEmailKindsAction } from "../actions";
import { NOTIFY_EMAIL_KINDS, NOTIFY_EMAIL_LABELS, type NotifyEmailKind } from "../email";

/**
 * USR-02 (owner (823) ב): a switch per kind of notification email (a new lead, a mention, an assigned task), off by default,
 * for this business. Quiet hours hold the email back until they end.
 */
export function NotifyEmailForm({ orgId, kinds }: { orgId: string; kinds: NotifyEmailKind[] }) {
  const [state, formAction] = useActionState<FormState, FormData>(saveNotifyEmailKindsAction.bind(null, orgId), null);
  return (
    <form action={formAction} className="space-y-3" noValidate>
      <FormError message={state && !state.ok ? state.message : null} />
      <FormNotice message={state?.ok ? state.message : null} />
      {NOTIFY_EMAIL_KINDS.map((kind) => (
        <Checkbox key={kind} name={`notify_email_${kind}`} label={NOTIFY_EMAIL_LABELS[kind]} defaultChecked={kinds.includes(kind)} />
      ))}
      <p className="text-sm text-ink-soft">
        המייל נשלח לכתובת שאיתה אתם נכנסים, רק בעסק הזה. בשעות השקט מייל על אזכור או משימה מחכה לסופן; ליד חדש נשלח מיד. התראה שכבר קראתם בפעמון לא נשלחת במייל.
      </p>
      <SubmitButton>שמירה</SubmitButton>
    </form>
  );
}

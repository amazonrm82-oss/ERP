"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { Checkbox } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import { EMAIL_REPLY_PERSONAL_TEXTS } from "@/features/message-sending/email-reply-forward";
import type { FormState } from "@/lib/action-result";

import { saveEmailReplyForwardOffAction } from "../actions";

/**
 * EML-04, owner (817) ב: the person's own option not to get customers' email replies by email. Shown while the business
 * forwards them; while the business switched forwards off the section only says so.
 */
export function EmailReplyForwardOffForm({ orgId, off, businessOn }: { orgId: string; off: boolean; businessOn: boolean }) {
  const [state, formAction] = useActionState<FormState, FormData>(saveEmailReplyForwardOffAction.bind(null, orgId), null);
  if (!businessOn) {
    return <p className="text-sm text-ink-soft">{EMAIL_REPLY_PERSONAL_TEXTS.businessOff}</p>;
  }
  return (
    <form action={formAction} className="space-y-4" noValidate>
      <FormError message={state && !state.ok ? state.message : null} />
      <FormNotice message={state?.ok ? state.message : null} />
      <Checkbox name="email_reply_forward_off" label={EMAIL_REPLY_PERSONAL_TEXTS.label} hint={EMAIL_REPLY_PERSONAL_TEXTS.hint} defaultChecked={off} />
      <SubmitButton>שמירה</SubmitButton>
    </form>
  );
}

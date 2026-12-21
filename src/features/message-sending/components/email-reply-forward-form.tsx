"use client";

import { useActionState } from "react";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { Checkbox } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { saveEmailReplyForwardAction } from "../actions";
import { EMAIL_REPLY_FORWARD_TEXTS } from "../email-reply-forward";

/** EML-04, owner (817) ב: the business's switch for forwarding customers' email replies (owners and admins; on by default). */
export function EmailReplyForwardForm({ orgId, enabled }: { orgId: string; enabled: boolean }) {
  const [state, formAction] = useActionState<FormState, FormData>(saveEmailReplyForwardAction.bind(null, orgId), null);
  const failure = state && !state.ok ? state : null;
  const checked = failure?.values ? failure.values.email_reply_forward === "on" : enabled;

  return (
    <form action={formAction} noValidate>
      <Card aria-labelledby="email-reply-forward-title">
        <CardHeader id="email-reply-forward-title" title={EMAIL_REPLY_FORWARD_TEXTS.title} />
        <CardBody className="space-y-4">
          <Checkbox name="email_reply_forward" label={EMAIL_REPLY_FORWARD_TEXTS.label} hint={EMAIL_REPLY_FORWARD_TEXTS.hint} defaultChecked={checked} />
          <p className="text-sm text-ink-soft">{EMAIL_REPLY_FORWARD_TEXTS.personal}</p>
          <FormError message={failure?.message} />
          <FormNotice message={state?.ok ? state.message : null} />
          <SubmitButton>שמירה</SubmitButton>
        </CardBody>
      </Card>
    </form>
  );
}

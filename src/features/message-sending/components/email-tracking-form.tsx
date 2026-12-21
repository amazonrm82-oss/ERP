"use client";

import { useActionState } from "react";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { Checkbox } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { saveEmailTrackingAction } from "../actions";
import { EMAIL_TRACKING_TEXTS } from "../email-tracking";

type Props = { orgId: string; enabled: boolean };

/** EML-06, owner (782) א: open and click counts of customer emails, off by default. Owners and admins of a writable business. */
export function EmailTrackingForm({ orgId, enabled }: Props) {
  const [state, formAction] = useActionState<FormState, FormData>(saveEmailTrackingAction.bind(null, orgId), null);
  const failure = state && !state.ok ? state : null;
  const checked = failure?.values ? failure.values.email_tracking === "on" : enabled;

  return (
    <form action={formAction} noValidate>
      <Card aria-labelledby="email-tracking-title">
        <CardHeader id="email-tracking-title" title={EMAIL_TRACKING_TEXTS.title} />
        <CardBody className="space-y-4">
          <p className="text-sm text-ink-soft">{EMAIL_TRACKING_TEXTS.intro}</p>
          <p className="text-sm font-medium text-ink" role="note">
            {EMAIL_TRACKING_TEXTS.privacy}
          </p>
          <p className="text-sm text-ink-soft">{EMAIL_TRACKING_TEXTS.accuracy}</p>
          <Checkbox name="email_tracking" label={EMAIL_TRACKING_TEXTS.label} hint={EMAIL_TRACKING_TEXTS.off} defaultChecked={checked} />
          <p className="text-sm text-ink-soft">{EMAIL_TRACKING_TEXTS.draft}</p>
          <FormError message={failure?.message} />
          <FormNotice message={state?.ok ? state.message : null} />
          <SubmitButton>שמירה</SubmitButton>
        </CardBody>
      </Card>
    </form>
  );
}

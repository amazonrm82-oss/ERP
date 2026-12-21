"use client";

import { useActionState } from "react";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { Checkbox } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { saveEmailTrackingAction } from "../actions";
import { EMAIL_TRACKING_TEXTS } from "../email-tracking";

type Props = { orgId: string; enabled: boolean; available: boolean };

/**
 * EML-06, owner (782) א: open and click counts of customer emails, off by default. Owners and admins of a writable business.
 * Owner (810) ב: without the plan key the switch is disabled ("זמין מחבילה בסיסית"); a switch left on from before can only be
 * turned off (the database refuses switching on and counts nothing meanwhile).
 */
export function EmailTrackingForm({ orgId, enabled, available }: Props) {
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
          <Checkbox
            name="email_tracking"
            label={EMAIL_TRACKING_TEXTS.label}
            hint={available ? EMAIL_TRACKING_TEXTS.off : enabled ? EMAIL_TRACKING_TEXTS.notInPlanOn : EMAIL_TRACKING_TEXTS.notInPlan}
            defaultChecked={checked}
            disabled={!available && !enabled}
          />
          <p className="text-sm text-ink-soft">{EMAIL_TRACKING_TEXTS.draft}</p>
          <FormError message={failure?.message} />
          <FormNotice message={state?.ok ? state.message : null} />
          {available || enabled ? <SubmitButton>שמירה</SubmitButton> : null}
        </CardBody>
      </Card>
    </form>
  );
}

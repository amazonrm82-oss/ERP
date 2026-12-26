"use client";

import { useActionState } from "react";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { Checkbox, SelectField, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { saveCancellationPolicyAction } from "../actions";
import { LATE_HOURS_MAX, LATE_HOURS_MIN, POLICY_ACTION_LABELS, POLICY_ACTIONS, type CancellationPolicy } from "../policy";

/** PKG-04: the business's cancellation policy. Owners and admins of a writable business. */
export function CancellationPolicyForm({ orgId, policy, inPlan }: { orgId: string; policy: CancellationPolicy; inPlan: boolean }) {
  const [state, formAction] = useActionState<FormState, FormData>(saveCancellationPolicyAction.bind(null, orgId), null);
  const failure = state && !state.ok ? state : null;
  const errors = failure?.fieldErrors ?? {};
  const v = failure?.values;

  return (
    <form action={formAction} noValidate>
      <Card aria-labelledby="cancellation-policy-title">
        <CardHeader id="cancellation-policy-title" title="מדיניות ביטול" />
        <CardBody className="space-y-5">
          <Checkbox
            name="enabled"
            label="המדיניות פועלת"
            defaultChecked={v ? v.enabled === "on" : policy.enabled}
            disabled={!inPlan && !policy.enabled}
            hint={
              inPlan
                ? "המדיניות חלה על ביטול של הלקוח בקישור האישי שלו ועל אי-הגעה. ביטול שעושה מישהו מהעסק לא מוריד כניסה ולא יוצר דמי ביטול."
                : "מדיניות ביטול אינה כלולה בחבילה. אפשר לשמור את ההגדרות כבויות."
            }
          />
          <TextField
            label="ביטול נחשב מאוחר כשהוא פחות מ (שעות לפני הפגישה)"
            name="late_hours"
            type="number"
            inputMode="numeric"
            min={LATE_HOURS_MIN}
            max={LATE_HOURS_MAX}
            step={1}
            dir="ltr"
            className="max-w-40"
            hint="בין 1 ל-168 (שבוע)."
            defaultValue={v?.late_hours ?? String(policy.lateHours)}
            error={errors.late_hours}
          />
          <SelectField label="כשהלקוח מבטל מאוחר" name="late_cancel_action" className="max-w-md" defaultValue={v?.late_cancel_action ?? policy.lateCancelAction} error={errors.late_cancel_action}>
            {POLICY_ACTIONS.map((a) => (
              <option key={a} value={a}>
                {POLICY_ACTION_LABELS[a]}
              </option>
            ))}
          </SelectField>
          <SelectField label="באי-הגעה" name="no_show_action" className="max-w-md" defaultValue={v?.no_show_action ?? policy.noShowAction} error={errors.no_show_action}>
            {POLICY_ACTIONS.map((a) => (
              <option key={a} value={a}>
                {POLICY_ACTION_LABELS[a]}
              </option>
            ))}
          </SelectField>
          <TextField
            label="דמי ביטול בש״ח (כולל מע״מ)"
            name="fee"
            inputMode="decimal"
            dir="ltr"
            autoComplete="off"
            className="max-w-40"
            hint="צריך רק כשאחת הפעולות היא דמי ביטול."
            defaultValue={v?.fee ?? (policy.feeAgorot != null ? String(policy.feeAgorot / 100) : "")}
            error={errors.fee}
          />
          <FormError message={failure?.message} />
          <FormNotice message={state?.ok ? state.message : null} />
          <SubmitButton>שמירה</SubmitButton>
        </CardBody>
      </Card>
    </form>
  );
}

"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { SelectField, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { addCommissionRuleAction, setCommissionMemberAction, setCommissionSplitAction } from "../actions";

type Choice = { value: string; label: string };

/** CMS-01: a rate for one product or category in a percent plan of won deals. */
export function RuleForm({ orgId, planId, targets }: { orgId: string; planId: string; targets: readonly Choice[] }) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(addCommissionRuleAction.bind(null, orgId, planId), null);
  const failure = state && !state.ok ? state : null;
  const errors = failure?.fieldErrors ?? {};
  return (
    <form action={formAction} className="space-y-2" noValidate>
      <FormNotice message={state?.ok ? "התעריף נוסף." : null} />
      {failure && Object.keys(errors).length === 0 ? <FormError message={failure.message} /> : null}
      <div className="flex flex-wrap items-end gap-3">
        <SelectField label="מוצר או קטגוריה" name="target" defaultValue={failure?.values?.target ?? ""} error={errors.target} className="min-w-0 flex-1 sm:max-w-xs">
          <option value="">בחרו</option>
          {targets.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </SelectField>
        <TextField label="אחוז" name="rate" inputMode="decimal" dir="ltr" defaultValue={failure?.values?.rate ?? ""} error={errors.rate} className="w-28" />
        <SubmitButton pending={pending} pendingText="מוסיפים…" variant="secondary">
          הוספת תעריף
        </SubmitButton>
      </div>
    </form>
  );
}

/** CMS-01: the plan a person is on ("" = none). */
export function MemberPlanForm({ orgId, userId, name, value, plans }: { orgId: string; userId: string; name: string; value: string; plans: readonly Choice[] }) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(setCommissionMemberAction.bind(null, orgId, userId), null);
  return (
    <form action={formAction} className="flex flex-wrap items-end gap-3" noValidate>
      <SelectField label={name} name="plan_id" defaultValue={value} className="min-w-0 flex-1 sm:max-w-xs">
        <option value="">בלי תוכנית</option>
        {plans.map((p) => (
          <option key={p.value} value={p.value}>
            {p.label}
          </option>
        ))}
      </SelectField>
      <SubmitButton pending={pending} pendingText="שומרים…" variant="secondary">
        שמירה
      </SubmitButton>
      {state && !state.ok ? <FormError message={state.message} /> : null}
      <FormNotice message={state?.ok ? "נשמר." : null} />
    </form>
  );
}

/** CMS-03: a person's share of the deal's commission; 0 removes it. */
export function SplitForm({ orgId, dealId, members }: { orgId: string; dealId: string; members: readonly Choice[] }) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(setCommissionSplitAction.bind(null, orgId, dealId), null);
  const failure = state && !state.ok ? state : null;
  const errors = failure?.fieldErrors ?? {};
  return (
    <form action={formAction} className="space-y-2" noValidate>
      <FormNotice message={state?.ok ? "החלוקה נשמרה." : null} />
      {failure && Object.keys(errors).length === 0 ? <FormError message={failure.message} /> : null}
      <div className="flex flex-wrap items-end gap-3">
        <SelectField label="משתמש" name="user_id" defaultValue={failure?.values?.user_id ?? ""} error={errors.user_id} className="min-w-0 flex-1 sm:max-w-xs">
          <option value="">בחרו</option>
          {members.map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))}
        </SelectField>
        <TextField label="חלק באחוזים" name="share" inputMode="decimal" dir="ltr" defaultValue={failure?.values?.share ?? ""} error={errors.share} className="w-28" />
        <SubmitButton pending={pending} pendingText="שומרים…" variant="secondary">
          שמירה
        </SubmitButton>
      </div>
    </form>
  );
}

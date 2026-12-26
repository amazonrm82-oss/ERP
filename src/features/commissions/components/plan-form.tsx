"use client";

import { useActionState, useState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { SelectField, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { addCommissionPlanAction, updateCommissionPlanAction } from "../actions";
import {
  BASIS_LABELS,
  COMMISSION_BASES,
  COMMISSION_KINDS,
  KIND_LABELS,
  PLAN_NAME_MAX,
  TIERS_MAX,
  kindFitsBasis,
  type CommissionBasis,
  type CommissionKind,
  type Tier,
} from "../model";

type Props = {
  orgId: string;
  plan?: { id: string; name: string; basis: CommissionBasis; kind: CommissionKind; rateBp: number | null; fixedAgorot: number | null; tiers: Tier[] };
};

const pct = (bp: number | null | undefined) => (bp === null || bp === undefined ? "" : String(bp / 100));
const ils = (agorot: number | null | undefined) => (agorot === null || agorot === undefined ? "" : String(agorot / 100));

/** CMS-01 / CMS-02: a plan's name, basis and kind, and its rate, fixed amount or tiers. */
export function PlanForm({ orgId, plan }: Props) {
  const action = plan ? updateCommissionPlanAction.bind(null, orgId, plan.id) : addCommissionPlanAction.bind(null, orgId);
  const [state, formAction, pending] = useActionState<FormState, FormData>(action, null);
  const failure = state && !state.ok ? state : null;
  const errors = failure?.fieldErrors ?? {};
  const values = failure?.values;
  const [basis, setBasis] = useState<CommissionBasis>((values?.basis as CommissionBasis) ?? plan?.basis ?? "won_deal");
  const [kind, setKind] = useState<CommissionKind>((values?.kind as CommissionKind) ?? plan?.kind ?? "percent_revenue");
  const tierRows = Math.max(3, Math.min(TIERS_MAX, (plan?.tiers.length ?? 0) + 1));
  return (
    <form action={formAction} className="space-y-4" noValidate>
      <FormNotice message={state?.ok ? (plan ? "התוכנית נשמרה." : "התוכנית נוספה.") : null} />
      {failure && Object.keys(errors).length === 0 ? <FormError message={failure.message} /> : null}
      <div className="grid gap-4 sm:grid-cols-3">
        <TextField label="שם התוכנית" name="name" required maxLength={PLAN_NAME_MAX} defaultValue={values?.name ?? plan?.name ?? ""} error={errors.name} />
        <SelectField label="על מה מחשבים" name="basis" value={basis} onChange={(e) => setBasis(e.target.value as CommissionBasis)} error={errors.basis}>
          {COMMISSION_BASES.map((b) => (
            <option key={b} value={b}>
              {BASIS_LABELS[b]}
            </option>
          ))}
        </SelectField>
        <SelectField label="סוג העמלה" name="kind" value={kind} onChange={(e) => setKind(e.target.value as CommissionKind)} error={errors.kind}>
          {COMMISSION_KINDS.filter((k) => kindFitsBasis(k, basis) || k === kind).map((k) => (
            <option key={k} value={k}>
              {KIND_LABELS[k]}
            </option>
          ))}
        </SelectField>
      </div>
      {kind === "percent_revenue" || kind === "percent_profit" ? (
        <TextField
          label="אחוז"
          name="rate"
          inputMode="decimal"
          dir="ltr"
          required
          defaultValue={values?.rate ?? pct(plan?.rateBp)}
          error={errors.rate}
          hint={kind === "percent_profit" ? "הרווח הוא ההכנסה משורות העסקה פחות העלות שלהן. שורה בלי עלות לא נספרת." : undefined}
          className="sm:max-w-xs"
        />
      ) : null}
      {kind === "fixed_per_deal" ? (
        <TextField label="סכום לעסקה (₪)" name="fixed" inputMode="decimal" dir="ltr" required defaultValue={values?.fixed ?? ils(plan?.fixedAgorot)} error={errors.fixed} className="sm:max-w-xs" />
      ) : null}
      {kind === "tiers" ? (
        <fieldset className="space-y-2">
          <legend className="text-md font-medium text-ink">מדרגות</legend>
          <p className="text-sm text-ink-soft">האחוז של המדרגה הגבוהה שהחודש הגיע אליה חל על כל החודש. המדרגה הראשונה מתחילה ב-0.</p>
          {errors.tiers ? <FormError message={errors.tiers} /> : null}
          {Array.from({ length: tierRows }, (_, index) => (
            <div key={index} className="grid gap-3 sm:grid-cols-2 sm:max-w-lg">
              <TextField
                label={`מדרגה ${index + 1}: מסכום (₪)`}
                name={`tier_from_${index}`}
                inputMode="decimal"
                dir="ltr"
                defaultValue={values?.[`tier_from_${index}`] ?? ils(plan?.tiers[index]?.from_agorot ?? (index === 0 ? 0 : null))}
              />
              <TextField label={`מדרגה ${index + 1}: אחוז`} name={`tier_rate_${index}`} inputMode="decimal" dir="ltr" defaultValue={values?.[`tier_rate_${index}`] ?? pct(plan?.tiers[index]?.rate_bp)} />
            </div>
          ))}
        </fieldset>
      ) : null}
      <SubmitButton pending={pending} pendingText="שומרים…">
        {plan ? "שמירת התוכנית" : "הוספת התוכנית"}
      </SubmitButton>
    </form>
  );
}

"use client";

import { useActionState, useState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { Checkbox, SelectField, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";
import { submitWith } from "@/lib/use-submit";

import { addApprovalRuleAction } from "../actions";
import { APPROVER_ROLE_LABELS, APPROVER_ROLES, KIND_LABELS, REQUESTER_ROLE_LABELS, REQUESTER_ROLES, type ApprovalKind, type ApproverKind } from "../model";

type Props = {
  orgId: string;
  // active members who are not viewers, for "a specific user"
  members: Array<{ userId: string; name: string }>;
};

/**
 * APR-01 / DSC-02: a new rule: when an approval is needed (a discount above a percent, or a quote above an amount), which
 * senders it binds, and who approves. A ceiling per role (DSC-02) is a rule per role.
 */
export function ApprovalRuleForm({ orgId, members }: Props) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(addApprovalRuleAction.bind(null, orgId), null);
  const failure = state && !state.ok ? state : null;
  const errors = failure?.fieldErrors ?? {};
  const values = failure?.values;
  const [kind, setKind] = useState<ApprovalKind>((values?.kind as ApprovalKind | undefined) ?? "quote_discount");
  const [approver, setApprover] = useState<ApproverKind>((values?.approver_kind as ApproverKind | undefined) ?? "team_manager");
  return (
    <form onSubmit={submitWith(formAction)} className="space-y-4" noValidate>
      <FormNotice message={state?.ok ? "הכלל נוסף." : null} />
      {failure && Object.keys(errors).length === 0 ? <FormError message={failure.message} /> : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField label="מתי נדרש אישור" name="kind" value={kind} onChange={(event) => setKind(event.currentTarget.value as ApprovalKind)} error={errors.kind}>
          <option value="quote_discount">{KIND_LABELS.quote_discount}: מעל אחוז מסוים</option>
          <option value="quote_amount">{KIND_LABELS.quote_amount}: מעל סכום מסוים</option>
          <option value="credit_amount">{KIND_LABELS.credit_amount}: מעל סכום מסוים</option>
        </SelectField>
        <TextField
          key={kind}
          label={
            kind === "quote_discount"
              ? "אחוז ההנחה המרבי בלי אישור"
              : kind === "credit_amount"
                ? "סכום הזיכוי המרבי בלי אישור (₪, לפני מע\"מ)"
                : "הסכום המרבי בלי אישור (₪, לפני מע\"מ)"
          }
          name="threshold"
          inputMode="decimal"
          dir="ltr"
          required
          defaultValue={values?.threshold ?? ""}
          hint={
            kind === "quote_discount"
              ? "ההנחה הכוללת בהצעה: הנחות השורות והנחת המסמך יחד, מול המחיר לפני הנחות."
              : kind === "credit_amount"
                ? "0 = כל חשבונית זיכוי צריכה אישור. הסכום נמדד כולל זיכויים קודמים של אותו לקוח ב-30 הימים האחרונים, של כל העובדים, לפני מע\"מ. הכלל חל על זיכוי שנרשם ידנית ועל זיכוי דרך ספק החשבוניות. החזרים כספיים עושים רק בעלים ומנהלי מערכת, ולכן הם לא צריכים אישור."
                : undefined
          }
          error={errors.threshold}
        />
      </div>
      <fieldset className="space-y-2" aria-describedby={errors.requester_roles ? "requester-roles-error" : undefined}>
        <legend className="text-md font-medium text-ink">למי הכלל חל</legend>
        <p className="text-sm text-ink-soft">בעלי העסק ומנהלי מערכת אף פעם לא צריכים אישור.</p>
        {REQUESTER_ROLES.map((role) => (
          <Checkbox
            key={role}
            label={REQUESTER_ROLE_LABELS[role]}
            name="requester_roles"
            value={role}
            defaultChecked={values ? (values.requester_roles ?? "").split(",").includes(role) : role === "member"}
          />
        ))}
        {errors.requester_roles ? (
          <p id="requester-roles-error" className="text-sm text-danger">
            {errors.requester_roles}
          </p>
        ) : null}
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField label="מי מאשר" name="approver_kind" value={approver} onChange={(event) => setApprover(event.currentTarget.value as ApproverKind)} error={errors.approver_kind}>
          <option value="team_manager">מנהל הצוות של מי ששולח</option>
          <option value="role">בעל תפקיד</option>
          <option value="user">משתמש מסוים</option>
        </SelectField>
        {approver === "role" ? (
          <SelectField label="התפקיד" name="approver_role" defaultValue={values?.approver_role ?? "admin"} error={errors.approver_role}>
            {APPROVER_ROLES.map((role) => (
              <option key={role} value={role}>
                {APPROVER_ROLE_LABELS[role]}
              </option>
            ))}
          </SelectField>
        ) : null}
        {approver === "user" ? (
          <SelectField label="המשתמש" name="approver_user_id" defaultValue={values?.approver_user_id ?? ""} error={errors.approver_user_id}>
            <option value="">בחרו משתמש</option>
            {members.map((member) => (
              <option key={member.userId} value={member.userId}>
                {member.name}
              </option>
            ))}
          </SelectField>
        ) : null}
      </div>
      <p className="text-sm text-ink-soft">
        מי ששלח את הבקשה לא יכול לאשר אותה. כשאין מי שהכלל מציין (אין מנהל צוות, אין בעל תפקיד אחר, או שהמשתמש עזב), בעלי העסק ומנהלי המערכת מאשרים. בעלי העסק יכולים תמיד לאשר, ובכלל של מנהל צוות גם כל מנהל מערכת.
      </p>
      <SubmitButton pending={pending} pendingText="שומרים…">
        הוספת הכלל
      </SubmitButton>
    </form>
  );
}

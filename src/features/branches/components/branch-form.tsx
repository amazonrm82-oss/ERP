"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { SelectField, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import { readWorkingHours } from "@/features/profile/working-hours";
import { HoursFields } from "@/features/work-hours/components/hours-fields";
import type { FormState } from "@/lib/action-result";
import { submitWith } from "@/lib/use-submit";

import { addBranchAction, updateBranchAction } from "../actions";
import { BRANCH_ADDRESS_MAX, BRANCH_NAME_MAX, BRANCH_PHONE_MAX, type Branch } from "../model";

type Props = {
  orgId: string;
  // the branch being edited; none = a new branch
  branch?: Branch;
  // the active members, for the responsible person
  members: Array<{ userId: string; name: string }>;
};

/** BRN-01: a branch's details: name, address, phone, the responsible person and its weekly hours (display only). */
export function BranchForm({ orgId, branch, members }: Props) {
  const action = branch ? updateBranchAction.bind(null, orgId, branch.id) : addBranchAction.bind(null, orgId);
  const [state, formAction, pending] = useActionState<FormState, FormData>(action, null);
  const failure = state && !state.ok ? state : null;
  const errors = failure?.fieldErrors ?? {};
  const values = failure?.values;
  const contact = values?.contact_user_id ?? branch?.contactUserId ?? "";
  // a responsible person who is no longer an active member stays shown until changed
  const listed = members.some((member) => member.userId === contact);
  return (
    <form onSubmit={submitWith(formAction)} className="space-y-4" noValidate>
      <FormNotice message={state?.ok ? (branch ? "הסניף נשמר." : "הסניף נוסף.") : null} />
      {failure && Object.keys(errors).length === 0 ? <FormError message={failure.message} /> : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label="שם הסניף"
          name="name"
          required
          maxLength={BRANCH_NAME_MAX}
          defaultValue={values?.name ?? branch?.name ?? ""}
          error={errors.name}
        />
        <TextField
          label="טלפון"
          name="phone"
          type="tel"
          dir="ltr"
          maxLength={BRANCH_PHONE_MAX}
          defaultValue={values?.phone ?? branch?.phone ?? ""}
          error={errors.phone}
        />
        <TextField
          label="כתובת"
          name="address"
          maxLength={BRANCH_ADDRESS_MAX}
          defaultValue={values?.address ?? branch?.address ?? ""}
          error={errors.address}
          className="sm:col-span-2"
        />
        <SelectField label="אחראי על הסניף" name="contact_user_id" defaultValue={contact} error={errors.contact_user_id}>
          <option value="">לא נבחר</option>
          {contact !== "" && !listed ? <option value={contact}>משתמש שאינו פעיל</option> : null}
          {members.map((member) => (
            <option key={member.userId} value={member.userId}>
              {member.name}
            </option>
          ))}
        </SelectField>
      </div>
      <HoursFields
        legend="שעות פעילות"
        hint="לתצוגה בלבד: השעות לא משנות חלוקת לידים או יומן. בלי יום מסומן לא מוצגות שעות."
        initial={readWorkingHours(branch?.workingHours) ?? {}}
        dayRange={{ start: "09:00", end: "18:00" }}
        error={errors.working_hours}
      />
      <SubmitButton pending={pending} pendingText="שומרים…">
        {branch ? "שמירת הסניף" : "הוספת הסניף"}
      </SubmitButton>
    </form>
  );
}

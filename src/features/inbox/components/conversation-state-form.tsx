"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { SelectField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { updateConversationAction } from "../actions";
import { CONVERSATION_STATUSES, CONVERSATION_STATUS_LABELS } from "../model";

type Props = {
  orgId: string;
  kind: string;
  recordId: string;
  stateId: string;
  status: string;
  assignedTo: string | null;
  members: { id: string; name: string }[];
};

/** MSG-07: the conversation's status and assignee (the database judges who may be assigned). */
export function ConversationStateForm({ orgId, kind, recordId, stateId, status, assignedTo, members }: Props) {
  const [state, formAction] = useActionState<FormState, FormData>(updateConversationAction.bind(null, orgId, kind, recordId, stateId), null);
  // an assignee who is no longer in the list (left, became a viewer) stays shown until changed
  const listed = assignedTo === null || members.some((m) => m.id === assignedTo);
  return (
    <form action={formAction} className="space-y-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <SelectField label="מצב" name="status" defaultValue={status}>
          {CONVERSATION_STATUSES.map((s) => (
            <option key={s} value={s}>
              {CONVERSATION_STATUS_LABELS[s]}
            </option>
          ))}
        </SelectField>
        <SelectField label="נציג" name="assigned_to" defaultValue={assignedTo ?? ""}>
          <option value="">לא מוקצית</option>
          {!listed && assignedTo ? <option value={assignedTo}>נציג שכבר לא ברשימה</option> : null}
          {members.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </SelectField>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton size="sm" pendingText="שומרים…">
          שמירה
        </SubmitButton>
        <FormNotice message={state?.ok ? (state.message ?? "נשמר.") : null} className="py-1.5" />
      </div>
      {state && !state.ok ? <FormError message={state.message} /> : null}
    </form>
  );
}

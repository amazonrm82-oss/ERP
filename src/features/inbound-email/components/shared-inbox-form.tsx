"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { SelectField, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";
import { submitWith } from "@/lib/use-submit";

import { saveSharedInboxAction } from "../actions";

type Props = {
  orgId: string;
  teams: { id: string; name: string }[];
  inbox?: { id: string; label: string; assignMode: "none" | "round_robin"; teamId: string | null };
  disabled?: boolean;
};

/** EML-07: a new shared inbox, or the name and assignment of one (one select carries the assignment and the team). */
export function SharedInboxForm({ orgId, teams, inbox, disabled }: Props) {
  const [state, dispatch, pending] = useActionState<FormState, FormData>(saveSharedInboxAction.bind(null, orgId), null);
  const failure = state && !state.ok ? state : null;
  const assign = !inbox ? "all" : inbox.assignMode === "none" ? "none" : inbox.teamId ? `team:${inbox.teamId}` : "all";
  return (
    <form onSubmit={submitWith(dispatch)} className="grid gap-3 sm:grid-cols-[1fr_16rem_auto] sm:items-end" noValidate>
      <input type="hidden" name="id" value={inbox?.id ?? ""} />
      <TextField
        label="שם התיבה"
        name="label"
        maxLength={40}
        required
        defaultValue={inbox?.label ?? ""}
        placeholder="למשל: info, שירות לקוחות"
        error={failure?.fieldErrors?.label}
        disabled={disabled}
      />
      <SelectField label="חלוקת שיחות חדשות" name="assign" defaultValue={assign} disabled={disabled}>
        <option value="all">בתורות, בין כל הצוות</option>
        {teams.map((team) => (
          <option key={team.id} value={`team:${team.id}`}>
            בתורות, בצוות {team.name}
          </option>
        ))}
        <option value="none">בלי חלוקה (משייכים ידנית)</option>
      </SelectField>
      <SubmitButton pending={pending} pendingText="שומרים…" disabled={disabled}>
        {inbox ? "שמירה" : "יצירת תיבה"}
      </SubmitButton>
      <FormError message={failure?.fieldErrors?.label ? null : failure?.message} className="sm:col-span-3" />
      <FormNotice message={state?.ok ? (state.message ?? "נשמר.") : null} className="sm:col-span-3" />
    </form>
  );
}

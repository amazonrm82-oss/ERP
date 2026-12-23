"use client";

import { useActionState, useState } from "react";

import { SelectField } from "@/components/ui/field";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { saveAdLeadRoutingAction } from "../actions";
import type { AdLeadRouting } from "../queries";

type Option = { id: string; name: string };

/**
 * CAP-13 (owner (834) ב): where one Google Ads or TikTok connection's leads go, as Meta's per-form setting: the business's
 * lead distribution (optionally within a team), or a fixed person.
 */
export function AdLeadRoutingEditor({
  orgId,
  integrationId,
  routing,
  members,
  teams,
}: {
  orgId: string;
  integrationId: string;
  routing: AdLeadRouting;
  members: Option[];
  teams: Option[];
}) {
  const [state, formAction] = useActionState<FormState, FormData>(saveAdLeadRoutingAction.bind(null, orgId, integrationId), null);
  const failure = state && !state.ok ? state : null;
  const values = failure?.values;
  const errors = failure?.fieldErrors ?? {};
  const [mode, setMode] = useState(values?.assign_mode ?? routing.assignMode);
  const radio = `ad-assign-${integrationId}`;

  return (
    <form action={formAction} className="space-y-4" noValidate>
      <FormError message={failure && !failure.fieldErrors ? failure.message : null} />
      <fieldset className="space-y-4 rounded-md border border-line p-3">
        <legend className="px-1 text-sm font-medium">למי הולך ליד מהחיבור</legend>
        <div className="space-y-2">
          <label className="flex items-start gap-2.5 text-md" htmlFor={`${radio}-rr`}>
            <input id={`${radio}-rr`} type="radio" name="assign_mode" value="round_robin" checked={mode === "round_robin"} onChange={() => setMode("round_robin")} className="mt-1 size-4 accent-accent" />
            <span>לפי חלוקת הלידים של העסק</span>
          </label>
          <label className="flex items-start gap-2.5 text-md" htmlFor={`${radio}-owner`}>
            <input id={`${radio}-owner`} type="radio" name="assign_mode" value="owner" checked={mode === "owner"} onChange={() => setMode("owner")} className="mt-1 size-4 accent-accent" />
            <span>לאחראי קבוע</span>
          </label>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField label={mode === "round_robin" ? "מי משתתף בחלוקה" : "הצוות של הליד"} name="team_id" defaultValue={values?.team_id ?? routing.teamId ?? ""} error={errors.team_id}>
            <option value="">{mode === "round_robin" ? "כל המשתמשים בעסק" : "ללא צוות"}</option>
            {teams.map((team) => (
              <option key={team.id} value={team.id}>
                צוות {team.name}
              </option>
            ))}
          </SelectField>
          <SelectField
            label={mode === "round_robin" ? "אם אף אחד לא זמין" : "האחראי"}
            name="owner_id"
            defaultValue={values?.owner_id ?? routing.ownerId ?? ""}
            error={errors.owner_id}
          >
            <option value="">{mode === "round_robin" ? "ללא אחראי" : "בחירה"}</option>
            {members.map((member) => (
              <option key={member.id} value={member.id}>
                {member.name}
              </option>
            ))}
          </SelectField>
        </div>
      </fieldset>
      <SubmitButton>שמירה</SubmitButton>
      <FormNotice message={state?.ok ? (state.message ?? null) : null} />
    </form>
  );
}

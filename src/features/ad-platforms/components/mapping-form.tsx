"use client";

import { useActionState, useState } from "react";

import { SelectField, TextField } from "@/components/ui/field";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { SubmitButton } from "@/components/ui/submit-button";
import type { FormState } from "@/lib/action-result";

import { addAdMappingAction } from "../actions";
import { AD_EVENT_SUGGESTIONS, AD_PLATFORM_LABELS, AD_TRIGGER_KINDS, AD_TRIGGER_LABELS, type AdTriggerKind } from "../model";
import type { AdPlatform } from "../providers/types";

type Option = { id: string; name: string };

/** ADS-02/03/05: a new mapping: a platform, a move (a status, a stage, "not relevant" or "won") and the event's name. */
export function AdMappingForm({ orgId, platforms, statuses, stages }: { orgId: string; platforms: AdPlatform[]; statuses: Option[]; stages: Option[] }) {
  const [state, formAction] = useActionState<FormState, FormData>(addAdMappingAction.bind(null, orgId), null);
  const failure = state && !state.ok ? state : null;
  const errors = failure?.fieldErrors ?? {};
  const [kind, setKind] = useState<AdTriggerKind>((failure?.values?.trigger_kind as AdTriggerKind | undefined) ?? "lead_status");
  const targets = kind === "lead_status" ? statuses : kind === "deal_stage" ? stages : null;
  return (
    <form action={formAction} className="space-y-4" noValidate>
      <FormError message={failure && !failure.fieldErrors ? failure.message : null} />
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField label="פלטפורמה" name="platform" defaultValue={failure?.values?.platform ?? platforms[0]} error={errors.platform}>
          {platforms.map((p) => (
            <option key={p} value={p}>
              {AD_PLATFORM_LABELS[p]}
            </option>
          ))}
        </SelectField>
        <SelectField label="מתי" name="trigger_kind" value={kind} onChange={(e) => setKind(e.target.value as AdTriggerKind)} error={errors.trigger_kind}>
          {AD_TRIGGER_KINDS.map((k) => (
            <option key={k} value={k}>
              {AD_TRIGGER_LABELS[k]}
            </option>
          ))}
        </SelectField>
        {targets ? (
          <SelectField label={kind === "lead_status" ? "סטטוס" : "שלב"} name="target" defaultValue={failure?.values?.target ?? ""} error={errors.target} required>
            <option value="">בחרו…</option>
            {targets.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </SelectField>
        ) : null}
        <TextField
          label="שם האירוע בפלטפורמה"
          name="event_name"
          dir="ltr"
          maxLength={40}
          required
          list="ad-event-names"
          defaultValue={failure?.values?.event_name ?? ""}
          error={errors.event_name}
          hint="באותיות לועזיות, למשל Qualified Lead."
        />
        <datalist id="ad-event-names">
          {AD_EVENT_SUGGESTIONS.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
      </div>
      <SubmitButton variant="secondary">הוספת מיפוי</SubmitButton>
      <FormNotice message={state?.ok ? (state.message ?? null) : null} />
    </form>
  );
}

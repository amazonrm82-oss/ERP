"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { SelectField, TextareaField, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import { FormGuard } from "@/components/ui/unsaved-changes";
import { RecordLinkPicker } from "@/features/custom-fields/components/record-link-picker";
import type { FormState } from "@/lib/action-result";
import { submitWith } from "@/lib/use-submit";

import { createServiceCallAction, updateServiceCallAction } from "../call-actions";
import { SERVICE_CALL_DESCRIPTION_MAX, SERVICE_CALL_STATUS_LABELS, SERVICE_CALL_STATUSES } from "../model";

type Choice = { id: string; label: string } | null;
type Option = { id: string; name: string };

export type ServiceCallFormInitial = {
  type_id: string;
  asset_id: string;
  technician_id: string;
  status: string;
  description: string;
  window_date: string;
  window_from: string;
  window_until: string;
  contact: Choice;
  company: Choice;
  deal: Choice;
  // the ticket it is opened from (kept as it is)
  ticket_id: string;
  source: "manual" | "ticket" | "deal";
};

type Props = {
  orgId: string;
  // null = a new call
  callId: string | null;
  initial: ServiceCallFormInitial;
  types: Array<Option & { isActive: boolean }>;
  technicians: Option[];
  assets: Option[];
  terms: { contact: string; deal: string };
};

/** FSM-02: one form for a new service call and for changing one. The arrival window is typed in the business's zone. */
export function ServiceCallForm({ orgId, callId, initial, types, technicians, assets, terms }: Props) {
  const action = callId ? updateServiceCallAction.bind(null, orgId, callId) : createServiceCallAction.bind(null, orgId);
  const [state, formAction, pending] = useActionState<FormState, FormData>(action, null);
  const failed = state && !state.ok ? state : null;
  const values = failed?.values ?? {};
  const errors = failed?.fieldErrors ?? {};
  const value = (name: "type_id" | "asset_id" | "technician_id" | "status" | "description" | "window_date" | "window_from" | "window_until") =>
    values[name] ?? initial[name];
  // a switched-off type stays offered on the call that already has it
  const shownTypes = types.filter((t) => t.isActive || t.id === initial.type_id);

  return (
    <form onSubmit={submitWith(formAction)} className="space-y-4" noValidate>
      <FormGuard state={state} />
      {failed && Object.keys(errors).length === 0 ? <FormError message={failed.message} /> : null}
      <FormNotice message={state?.ok ? (state.message ?? null) : null} />
      <input type="hidden" name="ticket_id" value={initial.ticket_id} />
      {callId ? null : <input type="hidden" name="source" value={initial.source} />}
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField label="סוג" name="type_id" defaultValue={value("type_id")} error={errors.type_id}>
          <option value="">בלי סוג</option>
          {shownTypes.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </SelectField>
        <SelectField label="סטטוס" name="status" defaultValue={value("status") || "open"} error={errors.status}>
          {SERVICE_CALL_STATUSES.map((s) => (
            <option key={s} value={s}>
              {SERVICE_CALL_STATUS_LABELS[s]}
            </option>
          ))}
        </SelectField>
        <SelectField label="טכנאי" name="technician_id" defaultValue={value("technician_id")} error={errors.technician_id}>
          <option value="">בלי טכנאי</option>
          {technicians.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </SelectField>
        <SelectField label="נכס" name="asset_id" defaultValue={value("asset_id")} error={errors.asset_id}>
          <option value="">בלי נכס</option>
          {assets.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </SelectField>
      </div>
      <fieldset className="space-y-2">
        <legend className="font-medium text-ink">חלון הגעה</legend>
        <div className="grid gap-4 sm:grid-cols-3">
          <TextField label="יום" name="window_date" type="date" defaultValue={value("window_date")} error={errors.window_date} />
          <TextField label="משעה" name="window_from" type="time" defaultValue={value("window_from")} error={errors.window_from} />
          <TextField label="עד שעה" name="window_until" type="time" defaultValue={value("window_until")} error={errors.window_until} />
        </div>
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        <RecordLinkPicker orgId={orgId} target="contact" name="contact_id" label={terms.contact} initial={initial.contact} error={errors.contact_id} hint="איש קשר או חברה, לפחות אחד מהם." />
        <RecordLinkPicker orgId={orgId} target="company" name="company_id" label="חברה" initial={initial.company} error={errors.company_id} />
        <RecordLinkPicker orgId={orgId} target="deal" name="deal_id" label={terms.deal} initial={initial.deal} error={errors.deal_id} hint="לא חובה." />
      </div>
      <TextareaField label="תיאור" name="description" maxLength={SERVICE_CALL_DESCRIPTION_MAX} rows={4} defaultValue={value("description")} error={errors.description} />
      <SubmitButton pending={pending} pendingText="שומרים…">
        {callId ? "שמירה" : "פתיחת קריאה"}
      </SubmitButton>
    </form>
  );
}

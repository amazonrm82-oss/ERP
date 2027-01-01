"use client";

import { useActionState } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { TextareaField, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import { FormGuard } from "@/components/ui/unsaved-changes";
import { RecordLinkPicker } from "@/features/custom-fields/components/record-link-picker";
import { RequestedProductPicker } from "@/features/requested-product/components/requested-product-picker";
import type { FormState } from "@/lib/action-result";
import { submitWith } from "@/lib/use-submit";

import { createAssetAction, updateAssetAction } from "../asset-actions";
import { ASSET_ADDRESS_MAX, ASSET_NAME_MAX, ASSET_NOTES_MAX, ASSET_SERIAL_MAX } from "../model";

type Choice = { id: string; label: string } | null;

export type AssetFormInitial = {
  name: string;
  serial_number: string;
  installed_on: string;
  warranty_ends_on: string;
  address: string;
  notes: string;
  product: { id: string; name: string } | null;
  contact: Choice;
  company: Choice;
  deal: Choice;
};

type Props = {
  orgId: string;
  // null = a new asset
  assetId: string | null;
  initial: AssetFormInitial;
  // FLD-10: the words the business uses
  terms: { contact: string; deal: string };
};

/** FSM-01: one form for a new asset and for changing one. */
export function AssetForm({ orgId, assetId, initial, terms }: Props) {
  const action = assetId ? updateAssetAction.bind(null, orgId, assetId) : createAssetAction.bind(null, orgId);
  const [state, formAction, pending] = useActionState<FormState, FormData>(action, null);
  const failed = state && !state.ok ? state : null;
  const values = failed?.values ?? {};
  const errors = failed?.fieldErrors ?? {};
  const value = (name: "name" | "serial_number" | "installed_on" | "warranty_ends_on" | "address" | "notes") => values[name] ?? initial[name];

  return (
    <form onSubmit={submitWith(formAction)} className="space-y-4" noValidate>
      <FormGuard state={state} />
      {failed && Object.keys(errors).length === 0 ? <FormError message={failed.message} /> : null}
      <FormNotice message={state?.ok ? (state.message ?? null) : null} />
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label="שם הנכס" name="name" required maxLength={ASSET_NAME_MAX} autoComplete="off" defaultValue={value("name")} error={errors.name} hint="למשל: מזגן בסלון." />
        <RequestedProductPicker orgId={orgId} name="product_id" label="מוצר מהקטלוג" hint="לא חובה. מוצרים פעילים מהקטלוג." initial={initial.product} error={errors.product_id} />
        <TextField label="מספר סידורי" name="serial_number" maxLength={ASSET_SERIAL_MAX} autoComplete="off" dir="ltr" defaultValue={value("serial_number")} error={errors.serial_number} />
        <TextField label="כתובת ההתקנה" name="address" maxLength={ASSET_ADDRESS_MAX} autoComplete="off" defaultValue={value("address")} error={errors.address} />
        <TextField label="תאריך התקנה" name="installed_on" type="date" defaultValue={value("installed_on")} error={errors.installed_on} />
        <TextField label="סוף האחריות" name="warranty_ends_on" type="date" defaultValue={value("warranty_ends_on")} error={errors.warranty_ends_on} />
        <RecordLinkPicker orgId={orgId} target="contact" name="contact_id" label={terms.contact} initial={initial.contact} error={errors.contact_id} hint="איש קשר או חברה, לפחות אחד מהם." />
        <RecordLinkPicker orgId={orgId} target="company" name="company_id" label="חברה" initial={initial.company} error={errors.company_id} />
        <RecordLinkPicker orgId={orgId} target="deal" name="deal_id" label={terms.deal} initial={initial.deal} error={errors.deal_id} hint="לא חובה." />
      </div>
      <TextareaField label="הערות" name="notes" maxLength={ASSET_NOTES_MAX} rows={3} defaultValue={value("notes")} error={errors.notes} />
      <SubmitButton pending={pending} pendingText="שומרים…">
        {assetId ? "שמירה" : "הוספת נכס"}
      </SubmitButton>
    </form>
  );
}

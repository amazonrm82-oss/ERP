"use client";

import { useActionState, useCallback } from "react";

import { FormError, FormNotice } from "@/components/ui/feedback";
import { TextField } from "@/components/ui/field";
import { SearchPicker, type SearchPickerChoice } from "@/components/ui/search-picker";
import { SubmitButton } from "@/components/ui/submit-button";
import { FormGuard } from "@/components/ui/unsaved-changes";
import { ContactPicker } from "@/features/contacts/components/contact-picker";
import { CustomFieldInputs } from "@/features/custom-fields/components/custom-field-inputs";
import type { CustomValues, FieldDefinition } from "@/features/custom-fields/types";
import type { FormState } from "@/lib/action-result";

import { createCustomObjectRecordAction, searchCustomObjectDealsAction, updateCustomObjectRecordAction } from "../actions";
import { CUSTOM_OBJECT_TITLE_MAX } from "../model";

type Props = {
  orgId: string;
  typeId: string;
  singular: string;
  fields: FieldDefinition[];
  // the business's words for a contact and a deal (FLD-10)
  contactLabel: string;
  dealLabel: string;
  // the same with the article ("איש הקשר", "העסקה")
  contactThe: string;
  dealThe: string;
  // an existing record (edit); absent on a new one
  record?: { id: string; title: string; customFields: CustomValues };
  contact: SearchPickerChoice;
  deal: SearchPickerChoice;
};

/** FLD-13: a record's title, its optional contact and deal, and its type's fields. */
export function CustomObjectRecordForm({ orgId, typeId, singular, fields, contactLabel, dealLabel, contactThe, dealThe, record, contact, deal }: Props) {
  const action = record ? updateCustomObjectRecordAction.bind(null, orgId, typeId, record.id) : createCustomObjectRecordAction.bind(null, orgId, typeId);
  const [state, formAction, pending] = useActionState<FormState, FormData>(action, null);
  const failure = state && !state.ok ? state : null;
  const errors = failure?.fieldErrors ?? {};
  const values = failure?.values;
  const searchDeals = useCallback((query: string) => searchCustomObjectDealsAction(orgId, query), [orgId]);
  return (
    <form action={formAction} className="space-y-4" noValidate>
      {failure && Object.keys(errors).length === 0 ? <FormError message={failure.message} /> : null}
      {state?.ok ? <FormNotice message={state.message} /> : null}
      <FormGuard state={state} />
      <TextField
        label="כותרת"
        name="title"
        required
        maxLength={CUSTOM_OBJECT_TITLE_MAX}
        defaultValue={values?.title ?? record?.title ?? ""}
        error={errors.title}
        hint={`השם של ה${singular} ברשימה, למשל כתובת, מספר פוליסה או שם הקורס`}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <ContactPicker orgId={orgId} label={contactLabel} name="contact_id" initial={contact} error={errors.contact_id} hint={`לא חובה. מי שרואה את ${contactThe} רואה גם את הרשומה.`} />
        <SearchPicker
          label={dealLabel}
          name="deal_id"
          initial={deal}
          search={searchDeals}
          placeholder="הקלידו שם"
          error={errors.deal_id}
          hint={`לא חובה. כשיש קישור, ההרשאות הן של ${dealThe}.`}
        />
      </div>
      <CustomFieldInputs definitions={fields} stored={record?.customFields} submitted={values} errors={errors} />
      <SubmitButton pending={pending} pendingText="שומרים…">
        {record ? "שמירה" : `הוספת ${singular}`}
      </SubmitButton>
    </form>
  );
}

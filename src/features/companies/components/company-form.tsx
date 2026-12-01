"use client";

import { useActionState } from "react";

import { ButtonLink } from "@/components/ui/button";
import { FormError } from "@/components/ui/feedback";
import { SubmitButton } from "@/components/ui/submit-button";
import { FormGuard } from "@/components/ui/unsaved-changes";
import { DuplicateNotice } from "@/features/data-quality/components/duplicate-notice";
import { BillingSection } from "@/features/billing/components/billing-fields";
import type { BillingPriceList } from "@/features/billing/queries";
import { CustomFieldInputs } from "@/features/custom-fields/components/custom-field-inputs";
import type { FieldDefinition } from "@/features/custom-fields/types";
import type { RecordType } from "@/features/record-type-options/schema";
import type { FormState } from "@/lib/action-result";
import { paths } from "@/lib/paths";

import { createCompanyAction } from "../actions";
import { CompanyFields } from "./company-fields";
import { ValidationRulesCheck } from "@/features/validation-rules/components/validation-rules-check";

/** New company form. On success the action redirects to the company's page. */
export function CompanyForm({ orgId, fields, types, priceLists }: { orgId: string; fields: FieldDefinition[]; types: RecordType[]; priceLists: BillingPriceList[] | null }) {
  const [state, formAction] = useActionState<FormState, FormData>(createCompanyAction.bind(null, orgId), null);
  const failure = state && !state.ok ? state : null;

  return (
    <form action={formAction} className="space-y-4" noValidate>
      <FormGuard state={state} />
      <FormError message={failure?.message} />
      {failure?.fieldErrors?.allow_duplicate ? <DuplicateNotice href={failure.fieldErrors.allow_duplicate} createLabel="ליצור חברה חדשה בכל זאת" /> : null}
      <CompanyFields values={failure?.values ?? {}} errors={failure?.fieldErrors ?? {}} types={types} parent={{ orgId, companyId: "", initial: null }} />
      <CustomFieldInputs definitions={fields} submitted={failure?.values} errors={failure?.fieldErrors} objectType="company" />
      <ValidationRulesCheck orgId={orgId} objectType="company" />
      <BillingSection subject="company" values={failure?.values ?? {}} errors={failure?.fieldErrors ?? {}} priceLists={priceLists} />
      <div className="flex flex-wrap gap-2 pt-1">
        <SubmitButton pendingText="יוצרים חברה…">יצירת חברה</SubmitButton>
        <ButtonLink href={paths.companies(orgId)} variant="ghost">
          ביטול
        </ButtonLink>
      </div>
    </form>
  );
}

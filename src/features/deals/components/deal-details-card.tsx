"use client";

import { DealAmountField } from "@/features/deal-currency/components/deal-amount-field";
import { foreignAmountLine, type DealForeignView } from "@/features/deal-currency/view";
import { BranchField } from "@/features/branches/components/branch-field";
import type { BranchOption } from "@/features/branches/model";
import Link from "next/link";
import { useActionState, useState } from "react";

import { DEFAULT_TERMS, type OrgTerms } from "@/features/terminology/terms";
import { useEditFocus } from "@/features/data-quality/use-edit-focus";

import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { FormError, FormNotice } from "@/components/ui/feedback";
import { SelectField, TextField } from "@/components/ui/field";
import { initialChoice, pickerLabelName } from "@/components/ui/search-picker-logic";
import { SubmitButton } from "@/components/ui/submit-button";
import { FormGuard } from "@/components/ui/unsaved-changes";
import { LayoutDetails } from "@/features/card-layout/components/layout-details";
import type { CardLayoutGroup } from "@/features/card-layout/layout";
import { ContactPicker } from "@/features/contacts/components/contact-picker";
import { CustomFieldInputs } from "@/features/custom-fields/components/custom-field-inputs";
import { LossFields } from "@/features/deal-loss-reasons/components/loss-fields";
import type { LossReasonOption } from "@/features/deal-loss-reasons/queries";
import { COMPETITOR_MAX } from "@/features/deal-loss-reasons/schema";
import type { CustomValues, FieldDefinition } from "@/features/custom-fields/types";
import type { FormState } from "@/lib/action-result";
import type { StageKind } from "@/lib/database.types";
import { paths } from "@/lib/paths";

import { updateDealAction } from "../actions";
import { DEAL_CUSTOMER_APPROVAL_FIELD } from "../schema";
import { RequestDealCustomerApprovalForm } from "@/features/approvals/components/approval-forms";
import { dealValueHint, dealValueNote } from "../recurring";
import { RecurringFields } from "./recurring-fields";
import { ValidationRulesCheck } from "@/features/validation-rules/components/validation-rules-check";

type Option = { id: string; name: string };

export type DealDetailsView = {
  id: string;
  name: string;
  status: StageKind;
  contactId: string | null;
  contactName: string | null;
  companyId: string | null;
  companyName: string | null;
  // what the deal was lost with: the reason's current name, else the stored text
  lostReason: string | null;
  // DEAL-03: the reason picked from the list (null for old free text), and the competitor
  lossReason: LossReasonOption | null;
  competitor: string | null;
  // BRN-01: the stored branch (its name for reading), and the choices when the field may be set
  branch?: { id: string | null; name: string | null; pick: boolean; options: BranchOption[] };
  // formatted on the server so server and browser output cannot differ
  amountText: string;
  amountInput: string;
  // DEAL-07: the value is computed (deals.amount_auto); DLI-03: from the lines or the first year
  amountAuto: boolean;
  amountSource: string | null;
  // QUO-13: the amount is an accepted quote's total: "(לפי הצעה מס' X)" (deals.amount_quote_id), else null
  amountQuoteMark?: string | null;
  // DEAL-12: the amount in a foreign currency (null = shekels), and whether the edit form offers the currency choice
  foreign?: DealForeignView | null;
  currencyOffered?: boolean;
  expectedCloseDate: string | null;
  expectedCloseText: string | null;
  // DEAL-07: recurring revenue (kind null = one-time); texts formatted on the server
  recurring: {
    kind: string | null;
    kindText: string;
    amountText: string | null;
    amountInput: string;
    // DLI-03: the recurring amount follows the product lines (deals.recurring_amount_auto)
    amountAuto: boolean;
    startDate: string | null;
    startText: string | null;
    renewalDate: string | null;
    renewalText: string | null;
  };
  closedAtText: string | null;
  ownerName: string | null;
  createdAtText: string;
  // active custom fields and the values stored on the record
  custom: { definitions: FieldDefinition[]; values: CustomValues; builtins?: Record<string, string | null> };
};

// lossReasons: the organization's active loss reasons (DEAL-03)
// layout: the business's card layout (FLD-08); null or missing = the default layout
type Props = {
  orgId: string;
  deal: DealDetailsView;
  // LEAD-08: null = the companies module is switched off (no picker; the stored company is kept)
  companies: Option[] | null;
  lossReasons: LossReasonOption[];
  canEdit: boolean;
  focus?: string | null;
  layout?: CardLayoutGroup[] | null;
  // FLD-10: the business's words
  terms?: OrgTerms;
};

const linkClass = "text-accent underline underline-offset-4";

/** Deal details that switch in place between reading and editing. */
export function DealDetailsCard({ orgId, deal, companies, lossReasons, canEdit, focus, layout = null, terms = DEFAULT_TERMS }: Props) {
  // DQL-01: a missing field on the completeness card opens the card for editing at that input
  const [editing, setEditing] = useState(Boolean(focus) && canEdit);
  // a message from the last save (PL-03: the existing lines keep their prices when the customer changes)
  const [notice, setNotice] = useState<string | null>(null);
  useEditFocus("deal-details-title", focus, editing);
  const note = deal.amountQuoteMark ?? dealValueNote(deal.amountAuto, deal.amountSource);

  if (editing) {
    return (
      <DealEditForm
        orgId={orgId}
        deal={deal}
        companies={companies}
        lossReasons={lossReasons}
        terms={terms}
        onDone={(message) => {
          setNotice(message ?? null);
          setEditing(false);
        }}
      />
    );
  }

  return (
    <Card aria-labelledby="deal-details-title">
      <CardHeader
        id="deal-details-title"
        title={`פרטי ${terms.deal.theSingular}`}
        action={
          canEdit ? (
            <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>
              עריכה
            </Button>
          ) : null
        }
      />
      <CardBody>
        <FormNotice message={notice} className="mb-4" />
        <LayoutDetails
          type="deal"
          idPrefix="deal-details"
          layout={layout}
          custom={deal.custom}
          builtIn={{
            // DLI-03: "(לפי שורות המוצר)" / "(לפי שנה ראשונה)" when the value is computed
            amount: { value: deal.foreign ? foreignAmountLine(deal.foreign, deal.amountText) : note ? `${deal.amountText} ${note}` : deal.amountText },
            contact_id: {
              value:
                deal.contactId && deal.contactName ? (
                  <Link href={paths.contact(orgId, deal.contactId)} className={linkClass}>
                    {deal.contactName}
                  </Link>
                ) : null,
            },
            company_id: companies
              ? {
                  value:
                    deal.companyId && deal.companyName ? (
                      <Link href={paths.company(orgId, deal.companyId)} className={linkClass}>
                        {deal.companyName}
                      </Link>
                    ) : null,
                }
              : null,
            expected_close_date: { value: deal.expectedCloseText },
            recurring_kind: { value: deal.recurring.kindText },
            // the page passes the amount through shownRecurringAmount() (DLI-03: a following 0 is hidden)
            recurring_amount: deal.recurring.kind ? { value: deal.recurring.amountText } : null,
            recurring_start: deal.recurring.kind ? { value: deal.recurring.startText } : null,
            renewal_date: deal.recurring.kind ? { value: deal.recurring.renewalText } : null,
            closed_at: deal.closedAtText ? { value: deal.closedAtText } : null,
            lost_reason: deal.status === "lost" ? { value: deal.lostReason } : null,
            competitor: deal.competitor || deal.status === "lost" ? { value: deal.competitor } : null,
            owner_id: { value: deal.ownerName },
            // BRN-01: shown only when the deal has a branch
            branch_id: deal.branch?.name ? { value: deal.branch.name } : null,
            created_at: { value: deal.createdAtText },
          }}
        />
      </CardBody>
    </Card>
  );
}

type EditProps = { orgId: string; deal: DealDetailsView; companies: Option[] | null; lossReasons: LossReasonOption[]; onDone: (message?: string) => void; terms: OrgTerms };

function DealEditForm({ orgId, deal, companies, lossReasons, onDone, terms }: EditProps) {
  const [state, formAction] = useActionState<FormState, FormData>(async (prev, formData) => {
    const result = await updateDealAction(orgId, deal.id, prev, formData);
    if (result?.ok) {
      onDone(result.message);
    }
    return result;
  }, null);
  const failure = state && !state.ok ? state : null;
  const values = failure?.values;
  const errors = failure?.fieldErrors ?? {};
  // a refused form shows the contact it sent, named by the label the picker sent with it
  const contactValue = values
    ? initialChoice(values.contact_id, values[pickerLabelName("contact_id")], terms.contact.singular)
    : initialChoice(deal.contactId, deal.contactName, terms.contact.singular);
  const companyValue = values?.company_id ?? deal.companyId ?? "";
  // ANS-644: the won deal's new customer needs an approval; the request names the customer the form sent
  // the marker is the status of the deal's latest request; while one is pending nothing new is offered (review L3)
  const customerApproval = errors[DEAL_CUSTOMER_APPROVAL_FIELD] ?? null;

  return (
    <Card aria-labelledby="deal-details-title">
      <CardHeader id="deal-details-title" title={`עריכת ${terms.deal.theSingular}`} />
      <CardBody className="space-y-4">
        {customerApproval === "pending" ? (
          <FormNotice message="ממתין לאישור. אחרי האישור שמרו שוב את הלקוח החדש." />
        ) : customerApproval ? (
          <RequestDealCustomerApprovalForm
            key={`${values?.contact_id ?? ""}:${values?.company_id ?? ""}`}
            orgId={orgId}
            dealId={deal.id}
            contactId={values?.contact_id || null}
            companyId={values?.company_id || null}
          />
        ) : null}
        <form action={formAction} className="space-y-4" noValidate>
          <FormGuard state={state} />
          <FormError message={failure?.message} />
          <TextField
            label={`שם ${terms.deal.theSingular}`}
            name="name"
            required
            maxLength={200}
            autoComplete="off"
            defaultValue={values?.name ?? deal.name}
            error={errors.name}
          />
          <DealAmountField
            offer={deal.currencyOffered ?? false}
            currency={values?.foreign_currency ?? deal.foreign?.currency ?? "ILS"}
            amount={values?.amount ?? (deal.foreign ? deal.foreign.amountInput : deal.amountInput)}
            error={errors.amount}
            currencyError={errors.foreign_currency}
            hint={dealValueHint(deal.amountAuto, deal.amountSource)}
          />
          <ContactPicker
            key={`contact-${contactValue?.id ?? ""}`}
            orgId={orgId}
            label={terms.contact.singular}
            name="contact_id"
            initial={contactValue}
            error={errors.contact_id}
          />
          {companies ? (
            <SelectField key={`company-${companyValue}`} label="חברה" name="company_id" defaultValue={companyValue} error={errors.company_id}>
              <option value="">ללא חברה</option>
              {companies.map((company) => (
                <option key={company.id} value={company.id}>
                  {company.name}
                </option>
              ))}
            </SelectField>
          ) : (
            // LEAD-08: companies switched off; the stored company is sent back unchanged
            <input type="hidden" name="company_id" value={companyValue} />
          )}
          <TextField
            label="תאריך סגירה צפוי"
            name="expected_close_date"
            type="date"
            defaultValue={values?.expected_close_date ?? deal.expectedCloseDate ?? ""}
            error={errors.expected_close_date}
          />
          <RecurringFields
            initial={{ kind: deal.recurring.kind, amount: deal.recurring.amountInput, start: deal.recurring.startDate ?? "", renewal: deal.recurring.renewalDate ?? "" }}
            submitted={values}
            errors={errors}
            amountAuto={deal.recurring.amountAuto}
          />
          {deal.status === "lost" ? (
            <LossFields
              key={`loss-${values?.lost_reason_id ?? deal.lossReason?.id ?? ""}`}
              reasons={lossReasons}
              current={
                values?.lost_reason_id !== undefined
                  ? (lossReasons.find((reason) => reason.id === values.lost_reason_id) ?? (deal.lossReason?.id === values.lost_reason_id ? deal.lossReason : null))
                  : deal.lossReason
              }
              oldText={deal.lossReason ? null : deal.lostReason}
              competitor={values?.competitor ?? deal.competitor}
              errors={errors}
            />
          ) : (
            <TextField
              label="מתחרה"
              name="competitor"
              maxLength={COMPETITOR_MAX}
              autoComplete="off"
              defaultValue={values?.competitor ?? deal.competitor ?? ""}
              error={errors.competitor}
            />
          )}
          {deal.branch?.pick ? <BranchField options={deal.branch.options} value={values?.branch_id ?? deal.branch.id ?? ""} error={errors.branch_id} /> : null}
          <CustomFieldInputs definitions={deal.custom.definitions} stored={deal.custom.values} submitted={values} errors={errors} objectType="deal" record={{ object: "deal", id: deal.id }} builtins={deal.custom.builtins} />
          <ValidationRulesCheck orgId={orgId} objectType="deal" stored={deal.custom.values} builtins={deal.custom.builtins} />
          <div className="flex flex-wrap gap-2 pt-1">
            <SubmitButton size="sm">שמירה</SubmitButton>
            <Button variant="ghost" size="sm" onClick={() => onDone()}>
              ביטול
            </Button>
          </div>
        </form>
      </CardBody>
    </Card>
  );
}

"use client";

import Link from "next/link";
import { useActionState, useState } from "react";

import { byGender, DEFAULT_TERMS, type OrgTerms } from "@/features/terminology/terms";
import { CheckedTextField } from "@/features/data-quality/components/checked-field";
import { useEditFocus } from "@/features/data-quality/use-edit-focus";

import { Detail, DetailList } from "@/components/detail-list";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { FormError } from "@/components/ui/feedback";
import { SelectField, TextareaField, TextField } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/submit-button";
import { FormGuard } from "@/components/ui/unsaved-changes";
import { LayoutDetails } from "@/features/card-layout/components/layout-details";
import type { CardLayoutGroup } from "@/features/card-layout/layout";
import { CustomFieldInputs } from "@/features/custom-fields/components/custom-field-inputs";
import type { AttributionRow } from "@/features/intake/attribution";
import type { FirstSourceLock } from "@/features/attribution/source";
import type { CustomValues, FieldDefinition } from "@/features/custom-fields/types";
import type { FormState } from "@/lib/action-result";
import { formatMoney } from "@/lib/format";
import { productPath } from "@/features/products/paths";
import { RequestedProductPicker } from "@/features/requested-product/components/requested-product-picker";
import type { RequestedProduct } from "@/features/requested-product/queries";

import { updateLeadAction } from "../actions";
import type { LeadSourceOption } from "../queries";
import { budgetInputValue, LEAD_UTM_KEYS, type LeadUtmKey } from "../schema";
import { channelDetail, localeLabel } from "@/features/contacts/preferences";

import { LeadCampaignFields } from "./lead-campaign-fields";
import { GenderField } from "@/features/gender/components/gender-field";
import { BranchField } from "@/features/branches/components/branch-field";
import type { BranchOption } from "@/features/branches/model";
import { genderLabel } from "@/features/gender/gender";

import { LeadChannelField } from "./lead-channel-field";
import { LeadLocaleField } from "./lead-locale-field";
import { ValidationRulesCheck } from "@/features/validation-rules/components/validation-rules-check";

export type LeadDetailsView = {
  id: string;
  fullName: string | null;
  phone: string | null;
  email: string | null;
  companyName: string | null;
  sourceId: string | null;
  message: string | null;
  disqualifyReason: string | null;
  // formatted on the server so server and browser output cannot differ
  ownerName: string | null;
  createdAtText: string;
  // LEAD-02: the last contact logged on the timeline, formatted on the server; null when none yet
  lastContactText: string | null;
  // active custom fields and the values stored on the record
  custom: { definitions: FieldDefinition[]; values: CustomValues; builtins?: Record<string, string | null>; hebrewDates?: boolean };
  // CAP-02: campaign, UTM, pages and ad click ids the lead arrived with (first touch); only lines with a value
  attribution?: AttributionRow[];
  // LEAD-01: the editable part of it, plus the budget (agorot)
  campaign?: string | null;
  budgetAgorot?: number | null;
  utm?: Partial<Record<LeadUtmKey, string>>;
  // LEAD-04: the requested product (null: none, or not readable) and whether the plan has products
  requestedProduct?: { enabled: boolean; product: RequestedProduct | null };
  // CON-10: the stored channel code and where it came from (form | manual)
  preferredChannel?: string | null;
  preferredChannelSource?: string | null;
  // CAP-08: the stored language code
  preferredLocale?: string | null;
  // HEB-01: the stored gender code
  gender?: string | null;
  // BRN-01: the stored branch (its name for reading), and the choices when the field may be set
  branch?: { id: string | null; name: string | null; pick: boolean; options: BranchOption[] };
  // SEG-02: the latest automatic inquiry's source, campaign, UTM and time; empty when none arrived
  lastSource?: AttributionRow[];
  // DQL-04: the set parts of the first source this user may not change (null: owner or admin, nothing locked)
  firstSourceLock?: FirstSourceLock | null;
};

// layout: the business's card layout (FLD-08); null or missing = the default layout
// FLD-10: terms = the business's words
type Props = {
  orgId: string;
  lead: LeadDetailsView;
  sources: LeadSourceOption[];
  canWrite: boolean;
  focus?: string | null;
  layout?: CardLayoutGroup[] | null;
  terms?: OrgTerms;
};

/** Lead details that switch in place between reading and editing. */
export function LeadDetailsCard({ orgId, lead, sources, canWrite, focus, layout = null, terms = DEFAULT_TERMS }: Props) {
  // DQL-01: a missing field on the completeness card opens the card for editing at that input
  const [editing, setEditing] = useState(Boolean(focus) && canWrite);
  useEditFocus("lead-details-title", focus, editing);
  const sourceName = sources.find((source) => source.id === lead.sourceId)?.name ?? null;

  if (editing) {
    // mounted only while editing, so every edit starts with a clean form state
    return <LeadEditForm orgId={orgId} lead={lead} sources={sources} onDone={() => setEditing(false)} terms={terms} />;
  }

  return (
    <Card aria-labelledby="lead-details-title">
      <CardHeader
        id="lead-details-title"
        title={`פרטי ${terms.lead.theSingular}`}
        action={
          canWrite ? (
            <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>
              עריכה
            </Button>
          ) : null
        }
      />
      <CardBody>
        <LayoutDetails
          type="lead"
          idPrefix="lead-details"
          layout={layout}
          custom={lead.custom}
          builtIn={{
            full_name: { value: lead.fullName },
            phone: { value: lead.phone, ltr: true },
            email: { value: lead.email, ltr: true },
            company_name: { value: lead.companyName },
            source_id: { value: sourceName },
            requested_product_id:
              lead.requestedProduct && (lead.requestedProduct.enabled || lead.requestedProduct.product)
                ? { value: lead.requestedProduct.product ? <RequestedProductValue orgId={orgId} product={lead.requestedProduct.product} /> : null }
                : null,
            // CON-10: "(מטופס)" when the channel came from a public form
            preferred_channel: { value: channelDetail(lead.preferredChannel, lead.preferredChannelSource) },
            preferred_locale: { value: localeLabel(lead.preferredLocale) },
            // HEB-01
            gender: { value: genderLabel(lead.gender) },
            owner_id: { value: lead.ownerName },
            // BRN-01: shown only when the lead has a branch
            branch_id: lead.branch?.name ? { value: lead.branch.name } : null,
            budget: { value: lead.budgetAgorot != null ? formatMoney(lead.budgetAgorot) : null },
            last_contacted_at: { value: lead.lastContactText ?? "אין עדיין" },
            created_at: { value: lead.createdAtText },
            disqualify_reason: lead.disqualifyReason ? { value: lead.disqualifyReason } : null,
          }}
        />
        {lead.message ? (
          <div className="mt-4 border-t border-line pt-4">
            <p className="text-sm text-ink-soft">הודעה</p>
            <p className="mt-1 whitespace-pre-wrap break-words text-md">{lead.message}</p>
          </div>
        ) : null}
        {lead.attribution && lead.attribution.length > 0 ? (
          <section aria-labelledby="lead-attribution-title" className="mt-4 border-t border-line pt-4">
            <h3 id="lead-attribution-title" className="mb-3 text-sm text-ink-soft">
              מאיפה {byGender(terms.lead, "הגיע", "הגיעה")} {terms.lead.theSingular}
            </h3>
            <DetailList>
              {lead.attribution.map((row) => (
                <Detail key={row.label} label={row.label} value={row.value} ltr={row.ltr} />
              ))}
            </DetailList>
          </section>
        ) : null}
        {lead.lastSource && lead.lastSource.length > 0 ? (
          <section aria-labelledby="lead-last-source-title" className="mt-4 border-t border-line pt-4">
            <h3 id="lead-last-source-title" className="mb-3 text-sm text-ink-soft">
              פנייה אחרונה
            </h3>
            <DetailList>
              {lead.lastSource.map((row) => (
                <Detail key={row.label} label={row.label} value={row.value} ltr={row.ltr} />
              ))}
            </DetailList>
          </section>
        ) : null}
      </CardBody>
    </Card>
  );
}

function RequestedProductValue({ orgId, product }: { orgId: string; product: RequestedProduct }) {
  return (
    <span>
      <Link href={productPath(orgId, product.id)} className="text-accent underline underline-offset-4">
        <bdi>{product.name}</bdi>
      </Link>
      {product.note ? <span className="text-sm text-ink-soft"> ({product.note})</span> : null}
    </span>
  );
}

// DQL-04: under a locked part of the first source
export const FIRST_SOURCE_LOCKED_HINT = "המקור הראשון נעול. רק בעלים או מנהל מערכת יכולים לשנות אותו.";

type EditProps = { orgId: string; lead: LeadDetailsView; sources: LeadSourceOption[]; onDone: () => void; terms: OrgTerms };

function LeadEditForm({ orgId, lead, sources, onDone, terms }: EditProps) {
  const [state, formAction] = useActionState<FormState, FormData>(async (prev, formData) => {
    const result = await updateLeadAction(orgId, lead.id, prev, formData);
    if (result?.ok) {
      onDone();
    }
    return result;
  }, null);
  const failure = state && !state.ok ? state : null;
  const values = failure?.values;
  const errors = failure?.fieldErrors ?? {};
  const lock = lead.firstSourceLock ?? null;
  // DQL-04: a set source stays as it is (sent unchanged in a hidden input; the database refuses a change anyway)
  const sourceLocked = Boolean(lock?.source);
  const sourceValue = sourceLocked ? (lead.sourceId ?? "") : (values?.source_id ?? lead.sourceId ?? "");

  return (
    <Card aria-labelledby="lead-details-title">
      <CardHeader id="lead-details-title" title={`עריכת פרטי ${terms.lead.theSingular}`} />
      <CardBody>
        <form action={formAction} className="space-y-4" noValidate>
          <FormGuard state={state} />
          <FormError message={failure?.message} />
          <TextField
            label="שם מלא"
            name="full_name"
            maxLength={200}
            autoComplete="off"
            defaultValue={values?.full_name ?? lead.fullName ?? ""}
            error={errors.full_name}
          />
          <CheckedTextField
            check="phone"
            label="טלפון"
            name="phone"
            type="tel"
            dir="ltr"
            inputMode="tel"
            autoComplete="off"
            defaultValue={values?.phone ?? lead.phone ?? ""}
            error={errors.phone}
          />
          <CheckedTextField
            check="email"
            label="אימייל"
            name="email"
            type="email"
            dir="ltr"
            inputMode="email"
            autoComplete="off"
            defaultValue={values?.email ?? lead.email ?? ""}
            error={errors.email}
          />
          <TextField
            label="חברה"
            name="company_name"
            maxLength={200}
            autoComplete="off"
            defaultValue={values?.company_name ?? lead.companyName ?? ""}
            error={errors.company_name}
          />
          {sourceLocked ? <input type="hidden" name="source_id" value={sourceValue} /> : null}
          <SelectField
            key={`source-${sourceValue}`}
            label="מקור"
            name={sourceLocked ? undefined : "source_id"}
            defaultValue={sourceValue}
            disabled={sourceLocked}
            hint={sourceLocked ? FIRST_SOURCE_LOCKED_HINT : undefined}
            error={errors.source_id}
          >
            <option value="">ללא מקור</option>
            {sources.filter((source) => source.isActive || source.id === lead.sourceId).map((source) => (
              <option key={source.id} value={source.id}>
                {source.name}
              </option>
            ))}
          </SelectField>
          {lead.requestedProduct?.enabled ? (
            <RequestedProductPicker
              orgId={orgId}
              initial={lead.requestedProduct.product ? { id: lead.requestedProduct.product.id, name: lead.requestedProduct.product.name, note: lead.requestedProduct.product.note } : null}
              error={errors.requested_product_id}
            />
          ) : null}
          <LeadChannelField value={values?.preferred_channel ?? lead.preferredChannel ?? ""} error={errors.preferred_channel} />
          <LeadLocaleField value={values?.preferred_locale ?? lead.preferredLocale ?? ""} error={errors.preferred_locale} />
          <GenderField value={values?.gender ?? lead.gender ?? ""} error={errors.gender} className="sm:max-w-xs" />
          {lead.branch?.pick ? <BranchField options={lead.branch.options} value={values?.branch_id ?? lead.branch.id ?? ""} error={errors.branch_id} /> : null}
          <TextareaField
            label="הודעה"
            name="message"
            rows={4}
            maxLength={5000}
            defaultValue={values?.message ?? lead.message ?? ""}
            error={errors.message}
          />
          <LeadCampaignFields
            values={{
              campaign: values?.campaign ?? lead.campaign ?? "",
              budget: values?.budget ?? budgetInputValue(lead.budgetAgorot ?? null),
              ...Object.fromEntries(LEAD_UTM_KEYS.map((key) => [key, values?.[key] ?? lead.utm?.[key] ?? ""])),
            }}
            errors={errors}
            readOnlyNote
            locked={lock ? { campaign: lock.campaign, utm: lock.utm } : null}
          />
          <CustomFieldInputs definitions={lead.custom.definitions} stored={lead.custom.values} submitted={values} errors={errors} objectType="lead" record={{ object: "lead", id: lead.id }} builtins={lead.custom.builtins} />
          <ValidationRulesCheck orgId={orgId} objectType="lead" stored={lead.custom.values} builtins={lead.custom.builtins} />
          <div className="flex flex-wrap gap-2">
            <SubmitButton size="sm">שמירה</SubmitButton>
            <Button variant="ghost" size="sm" onClick={onDone}>
              ביטול
            </Button>
          </div>
        </form>
      </CardBody>
    </Card>
  );
}

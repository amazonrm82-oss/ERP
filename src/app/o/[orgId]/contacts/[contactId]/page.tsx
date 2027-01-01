import { LinkedCustomObjectsCard } from "@/features/custom-objects/components/linked-records-card";
import { Suspense } from "react";

import { AiRecordCard } from "@/features/ai/components/ai-record-card";
import { aiDraftDefaults } from "@/features/ai/queries";

import { getOrgTerms } from "@/features/terminology/queries";
import { createdLineText } from "@/features/imports/history";
import { ManualAutomationsButton } from "@/features/automations/components/manual-automations-button";
import { SendEmailButton } from "@/features/record-email/components/send-email-button";
import { SendSmsButton } from "@/features/record-sms/components/send-sms-button";
import { SendWhatsAppButton } from "@/features/record-whatsapp/components/send-whatsapp-button";
import { byGender } from "@/features/terminology/terms";
import { RecordConsents } from "@/features/consents/components/record-consents";
import { FollowButton } from "@/features/followers/components/follow-button";
import { ShareButton } from "@/features/record-shares/components/share-button";
import { getFollowState } from "@/features/followers/queries";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { Card, CardBody, CardHeader } from "@/components/ui/card";

import { ContactActions } from "@/components/contact-actions";
import { DoNotCallControl } from "@/features/do-not-call/components/do-not-call-control";
import { getDoNotCallChannels, isDoNotCall } from "@/features/do-not-call/queries";
import { recordTemplateValues } from "@/features/whatsapp/templates";
import { ShareSummary } from "@/features/share/components/share-summary";
import { recordSummary } from "@/features/share/summary";
import { QuickNote } from "@/features/activities/components/quick-note";
import { TrashRecordButton } from "@/components/trash-record-button";
import { FormError } from "@/components/ui/feedback";
import { PageHeader } from "@/components/ui/page-header";
import { PrintButton } from "@/features/print/components/print-button";
import { PersonExportLink } from "@/features/privacy-export/components/person-export-link";
import { PersonEraseButton } from "@/features/privacy-erase/components/person-erase-button";
import { PrintHeader } from "@/features/print/components/print-header";
import { Timeline } from "@/features/activities/components/timeline";
import { RecordTasks } from "@/features/tasks/components/record-tasks";
import { whatsappListContext } from "@/features/whatsapp/templates";
import { RecordMeetings } from "@/features/meetings/components/record-meetings";
import { RecordSummaryCard } from "@/features/record-summary/components/record-summary-card";
import { listFieldDefinitions } from "@/features/custom-fields/queries";
import { withFieldRefs } from "@/features/custom-fields/refs";
import { asCustomValues } from "@/features/custom-fields/types";
// FLD-12: the formula and roll-up values, under the user's RLS
import { computedValues } from "@/features/computed-fields/values-server";
import { listCompanyOptions } from "@/features/companies/queries";
import { getOrgModules } from "@/features/modules/queries";
import { ContactCompaniesCard } from "@/features/contact-companies/components/contact-companies-card";
import { listContactCompanies } from "@/features/contact-companies/queries";
import { ContactRelationsCard } from "@/features/contact-relations/components/contact-relations-card";
import { listContactRelations, listRelationTypes } from "@/features/contact-relations/queries";
import { relationChoices } from "@/features/contact-relations/types";
import { trashContactAction } from "@/features/contacts/actions";
import { getCardLayout } from "@/features/card-layout/queries";
import { ContactDetailsCard } from "@/features/contacts/components/contact-details-card";
import { contactDisplayName } from "@/features/contacts/display";
import { preferredContactChannel } from "@/features/contacts/preferences";
import { getContact } from "@/features/contacts/queries";
import { DomainLinkNote } from "@/features/company-domain/components/domain-link-note";
import { getDomainLinkInfo } from "@/features/company-domain/queries";
import { listRecordTypes } from "@/features/record-type-options/queries";
import { contactDealsWithRoles } from "@/features/deal-contacts/contact-deals";
import { listContactDealRoles } from "@/features/deal-contacts/queries";
import { RelatedDealsCard } from "@/features/deals/components/related-deals-card";
import { listRelatedDeals } from "@/features/deals/queries";
import { canEditRecordHint, getOrgContext } from "@/features/shell/queries";
import { TagPicker } from "@/features/tags/components/tag-picker";
import { listTags } from "@/features/tags/queries";
import { formatDate, formatDateTime, zoneDate } from "@/lib/format";
import { sourceRows } from "@/features/attribution/source";
import { isUuid, paths } from "@/lib/paths";
import { RecordHistory } from "@/features/audit/components/record-history";
import { RecordFiles } from "@/features/files/components/record-files";
import { DuplicatesCard } from "@/features/merge/components/duplicates-card";
import { isAdminRole } from "@/features/settings/permissions";
import { editFocusParam } from "@/features/data-quality/completeness";
import { CompletenessCard } from "@/features/data-quality/components/completeness-card";
import { BillingCard } from "@/features/billing/components/billing-card";
import { getRecordBilling } from "@/features/billing/queries";
import { RecordQuotesCard } from "@/features/quotes/components/record-quotes-card";
import { RecordOrdersCard } from "@/features/orders/components/record-orders-card";
import { RecordAssetsCard } from "@/features/field-service/components/record-assets-card";
import { RecordServiceCallsCard } from "@/features/field-service/components/record-service-calls-card";
import { RecordSignaturesCard } from "@/features/signatures/components/record-signatures-card";
import { LibraryLinksCard } from "@/features/library-links/components/library-links-card";
import { PrefillLinksCard } from "@/features/prefill-links/components/prefill-links-card";
import { RecordDocumentsCard } from "@/features/documents/components/record-documents-card";
import { RecordPaymentsCard } from "@/features/payments/components/record-payments-card";
import { PaymentLinksCard } from "@/features/payment-links/components/payment-links-card";
import { CustomerHoldCard } from "@/features/customer-holds/components/customer-hold-card";
import { CustomerPricesCard } from "@/features/customer-prices/components/customer-prices-card";
import { PunchCardsCard } from "@/features/punch-cards/components/punch-cards-card";
import { RecurringBillingsCard } from "@/features/recurring-billing/components/recurring-billings-card";
import { CustomerPromiseCard } from "@/features/collection/components/customer-promise-card";
import { DebtSummary } from "@/features/balances/components/debt-summary";
import { CustomerStatusSummary } from "@/features/customer-status/components/customer-status-summary";
import { LedgerCard } from "@/features/balances/components/ledger-card";
import { StatementLinkCard } from "@/features/statements/components/statement-link-card";
import { PortalLinkCard } from "@/features/customer-portal/components/portal-link-card";
import { orgHasFeature } from "@/features/settings/queries";
import { withHebrewDate } from "@/features/custom-fields/values";
import { NpsScoreCard } from "@/features/nps/components/nps-score-card";
import { getNpsSummary } from "@/features/nps/queries";
import { getContactSurveySummary } from "@/features/ticket-survey/queries";
import { scoreText } from "@/features/ticket-survey/staff";
import { ReferralLinkCard } from "@/features/referral-links/components/referral-link-card";
import { getReferralCard } from "@/features/referral-links/queries";
import { referralUrl } from "@/features/referral-links/referral";
import { siteOrigin } from "@/lib/site-origin";
import { logRecordView } from "@/features/record-views/log-server";

// FLD-10: the tab title in the business's word
export async function generateMetadata({ params }: Pick<Props, "params">): Promise<Metadata> {
  const { orgId } = await params;
  return { title: (await getOrgTerms(orgId)).contact.singular };
}

type Props = {
  params: Promise<{ orgId: string; contactId: string }>;
  // REC-06: tl = the timeline filter
  // CON-01: channels=failed after a create whose further phones or emails were not saved
  // BAL-01: lf, lt = the ledger's period
  searchParams: Promise<{ tl?: string | string[]; channels?: string | string[]; edit?: string | string[]; lf?: string | string[]; lt?: string | string[] }>;
};

export default async function ContactPage({ params, searchParams }: Props) {
  const [{ orgId, contactId }, { tl, channels, edit, lf, lt }] = await Promise.all([params, searchParams]);
  // DQL-01: open the details for editing at this input
  const focus = editFocusParam(edit);
  const context = await getOrgContext(orgId);
  if (!isUuid(contactId)) {
    notFound();
  }

  const [contact, mainDeals, dealRoles, fieldDefs, follow, billing, cardLayout, terms] = await Promise.all([
    getContact(orgId, contactId),
    listRelatedDeals(orgId, { contactId }),
    listContactDealRoles(orgId, contactId),
    listFieldDefinitions(orgId, "contact"),
    getFollowState(orgId, { kind: "contact", id: contactId }, context.user.id),
    // CON-08
    getRecordBilling(orgId, "contact", contactId),
    // FLD-08: the business's card layout (null = the default)
    getCardLayout(orgId, "contact"),
    // FLD-10: the business's words for contacts and deals
    getOrgTerms(orgId),
  ]);
  const [tags, takingPart] = await Promise.all([
    listTags(orgId),
    listRelatedDeals(orgId, { dealIds: dealRoles.map((entry) => entry.dealId) }),
  ]);
  const deals = contactDealsWithRoles(mainDeals, takingPart, dealRoles);
  if (!contact) {
    notFound();
  }
  // FLD-06 part B: the names of the record links and files this record holds, as this viewer may read them
  // PRV-05: a view of the contact (logged only in sensitive information mode)
  const [fields, aiDraftOn, , doNotCall, doNotCallChannels] = await Promise.all([
    withFieldRefs(orgId, fieldDefs, [contact.custom_fields]),
    // AI-04: the WhatsApp window offers an AI draft while AI is on (never to a viewer)
    aiDraftDefaults(orgId),
    logRecordView(orgId, "contact", contact.id),
    // CNS-12: the phone's "אל תתקשר" mark
    contact.phone_e164 ? isDoNotCall(orgId, "contact", contact.id) : Promise.resolve(false),
    // CNS-12: the further phones (CON-01) that are marked
    (contact.channels ?? []).some((ch) => ch.kind === "phone") ? getDoNotCallChannels(orgId, contact.id) : Promise.resolve([] as string[]),
  ]);
  const canEdit = canEditRecordHint(context, contact.owner_id);
  // LEAD-08: with companies switched off, the company field, the companies card and the domain note are left out
  const modules = await getOrgModules(orgId);
  const [companyOptions, types, domainLink, companyLinks, relationTypes, hasQuotes] = await Promise.all([
    canEdit && modules.companies ? listCompanyOptions(orgId) : [],
    canEdit ? listRecordTypes(orgId, "contact") : [],
    // CON-09: a company linked by the email domain, or the companies to pick from
    modules.companies ? getDomainLinkInfo(orgId, contact) : null,
    // CON-05: every company of the contact, with the role there
    modules.companies ? listContactCompanies(orgId, contact.id) : [],
    // CON-06: the business's relation types (the other person is searched in the form)
    listRelationTypes(orgId),
    // QUO-01
    orgHasFeature(orgId, "quotes"),
  ]);
  // HEB-04: the Hebrew date beside the Gregorian one (plan key hebrew_dates)
  const hebrewDates = await orgHasFeature(orgId, "hebrew_dates");
  // RET-03: the latest recommendation score (plan key nps_surveys)
  const npsSummary = (await orgHasFeature(orgId, "nps_surveys")) ? await getNpsSummary(orgId, contactId) : null;
  // TKT-05: the satisfaction scores of this contact's closed tickets (plan key tickets)
  const ticketSurvey = (await orgHasFeature(orgId, "tickets")) ? await getContactSurveySummary(orgId, contactId) : null;
  // RET-04: the customer's referral link (plan key referral_links)
  const referral = (await orgHasFeature(orgId, "referral_links")) ? await getReferralCard(orgId, contactId) : null;
  const referralForm = referral?.summary.formId ? referral.forms.find((f) => f.id === referral.summary.formId) : undefined;
  const referralLinkUrl = referral?.summary.code && referralForm ? referralUrl(await siteOrigin(), referralForm.token, referral.summary.code) : null;
  const companies = modules.companies ? companyOptions : null;
  const relations = await listContactRelations(orgId, contact.id, relationTypes);
  const name = contactDisplayName({ fullName: contact.full_name, email: contact.email, phone: contact.phone });

  return (
    <>
      {/* GAP-11: the card on paper (business name, printed at; the screen tools are left out) */}
      <PrintHeader orgName={context.org.name} timeZone={context.org.timeZone} />
      <PageHeader
        title={name}
        description={[contact.job_title, contact.companyName].filter(Boolean).join(", ") || undefined}
        back={{ href: paths.contacts(orgId), label: terms.contact.plural }}
        actions={
          <>
            <PrintButton />
            <FollowButton orgId={orgId} subject={{ kind: "contact", id: contact.id }} state={follow} />
            {/* REC-12: share the record with a member (owners, admins, team managers); its reads wait in Suspense */}
            <Suspense fallback={null}>
              <ShareButton orgId={orgId} kind="contact" recordId={contact.id} role={context.role} userId={context.user.id} canWrite={context.canWrite} />
            </Suspense>
            {context.canWrite ? <ManualAutomationsButton orgId={orgId} entity="contact" recordId={contact.id} /> : null}
            {/* EML-02: an email to the customer from a template, with the record's and the library's files; its reads wait in
                Suspense so the page renders first */}
            {context.canWrite ? (
              <Suspense fallback={null}>
                <SendEmailButton
                  orgId={orgId}
                  kind="contact"
                  recordId={contact.id}
                  userName={context.user.displayName}
                  businessName={context.org.name}
                  timeZone={context.org.timeZone}
                  canManageTemplates={isAdminRole(context.role)}
                />
              </Suspense>
            ) : null}
            {/* SMS-02: an SMS to the customer from a template; its reads wait in Suspense too */}
            {context.canWrite ? (
              <Suspense fallback={null}>
                <SendSmsButton
                  orgId={orgId}
                  kind="contact"
                  recordId={contact.id}
                  userName={context.user.displayName}
                  businessName={context.org.name}
                  timeZone={context.org.timeZone}
                  canManageTemplates={isAdminRole(context.role)}
                />
              </Suspense>
            ) : null}
            {/* WA-03 outbound: a WhatsApp message from the business's number (free text in the window, else an approved template) */}
            {context.canWrite ? (
              <Suspense fallback={null}>
                <SendWhatsAppButton orgId={orgId} kind="contact" recordId={contact.id} timeZone={context.org.timeZone} />
              </Suspense>
            ) : null}
          </>
        }
      />
      {/* BAL-02: the customer's open and overdue debt (its company's, when it has one), for whoever opens its ledger */}
      <DebtSummary orgId={orgId} where={{ contact: contact.id, company: null }} />
      {/* CON-11: the customer status by the last won deal, and the cumulative value */}
      <CustomerStatusSummary orgId={orgId} where={{ contact: contact.id, company: null }} />
      {channels === "failed" ? (
        <FormError
          className="mb-4"
          message={`${terms.contact.theSingular} ${byGender(terms.contact, "נוצר", "נוצרה")}, אבל לא כל הטלפונים והאימיילים הנוספים נשמרו. אפשר להוסיף אותם בעריכה.`}
        />
      ) : null}
      {domainLink ? (
        <div className="mb-4 print:hidden">
          <DomainLinkNote orgId={orgId} contactId={contact.id} info={domainLink} canEdit={canEdit} />
        </div>
      ) : null}
      <div className="mb-5 print:hidden">
        <ContactActions phone={contact.phone} phoneE164={contact.phone_e164} email={contact.email} saveHref={paths.vcard(orgId, "contact", contact.id)}
          callLog={context.canWrite ? { orgId, subject: { kind: "contact", id: contact.id }, name } : undefined}
          whatsappLog={
            context.canWrite
              ? {
                  orgId,
                  subject: { kind: "contact", id: contact.id },
                  name,
                  values: recordTemplateValues({ firstName: contact.first_name, fullName: contact.full_name, gender: contact.gender }, context),
                  ai: aiDraftOn ? { kind: "contact", recordId: contact.id, tone: aiDraftOn.tone } : undefined,
                }
              : undefined
          }
          preferred={preferredContactChannel(contact.preferred_channel)}
          doNotCall={doNotCall}
        />
        {contact.phone_e164 ? (
          <div className="mt-2">
            <DoNotCallControl
              orgId={orgId}
              kind="contact"
              id={contact.id}
              marked={doNotCall}
              canMark={context.canWrite && canEdit}
              canUnmark={context.canWrite && isAdminRole(context.role)}
            />
          </div>
        ) : null}
        <div className="mt-2">
          <ShareSummary
            text={recordSummary(name, [
              ["טלפון", contact.phone],
              ["אימייל", contact.email],
              ["חברה", contact.companyName],
              ["תפקיד", contact.job_title],
            ])}
          />
        </div>
        {context.canWrite ? <QuickNote orgId={orgId} subject={{ kind: "contact", id: contact.id }} className="mt-4 lg:hidden" /> : null}
      </div>

      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
        {/* On phones the record's own details come before its history. */}
        <div className="order-2 space-y-5 lg:order-1">
          <Timeline orgId={orgId} subject={{ kind: "contact", id: contact.id }} canWrite={context.canWrite} filter={tl} chatImport={canEdit} />
          {/* GAP-11: the files list prints (names, dates, uploaders); the card hides itself on paper when empty */}
          <RecordFiles orgId={orgId} subject={{ kind: "contact", id: contact.id }} canWrite={context.canWrite} userId={context.user.id} isAdmin={isAdminRole(context.role)} />
          <div className="space-y-5 print:hidden empty:hidden">
            <DuplicatesCard orgId={orgId} type="contact" id={contact.id} canMerge={context.canDelete} />
            <RecordHistory orgId={orgId} entityType="contacts" entityId={contact.id} />
          </div>
        </div>

        <div className="order-1 space-y-5 lg:order-2">

          <RecordSummaryCard orgId={orgId} type="contact" id={contact.id} currency={context.org.currency} timeZone={context.org.timeZone} />
          {/* AI-03: the record's AI helper (summary); its read waits in Suspense */}
          <Suspense fallback={null}>
            <AiRecordCard orgId={orgId} kind="contact" recordId={contact.id} role={context.role} canWrite={context.canWrite} userId={context.user.id} canEdit={canEditRecordHint(context, contact.owner_id)} timeZone={context.org.timeZone} />
          </Suspense>
          <RecordTasks orgId={orgId} subject={{ kind: "contact", id: contact.id }} canWrite={context.canWrite} whatsapp={whatsappListContext(context)} />
          <RecordMeetings orgId={orgId} subject={{ kind: "contact", id: contact.id }} canWrite={context.canWrite} timeZone={context.org.timeZone} userId={context.user.id} />
          <div className="print:hidden empty:hidden">
            <CompletenessCard orgId={orgId} type="contact" id={contact.id} editBase={canEdit ? paths.contact(orgId, contact.id) : null} />
          </div>
          <ContactDetailsCard
            layout={cardLayout}
            key={focus ?? "view"}
            focus={focus}
            orgId={orgId}
            canEdit={canEdit}
            companies={companies}
            types={types}
            doNotCall={{ primary: doNotCall, channelIds: doNotCallChannels }}
            contact={{
              ...contact,
              // GAP-12: an imported record shows its original creation day first
              createdAtText: createdLineText(formatDateTime(contact.created_at), contact.original_created_on ? formatDate(contact.original_created_on) : null),
              // SEG-02: the source itself is a card field; its campaign and UTM, then the latest automatic inquiry
              firstSource: sourceRows({ name: null, campaign: contact.campaign, utm: contact.utm }),
              lastSource: contact.last_source_at
                ? sourceRows({ name: contact.lastSourceName, campaign: contact.last_campaign, utm: contact.last_utm, atText: formatDateTime(contact.last_source_at) })
                : [],
              birthDateText: contact.birth_date ? (hebrewDates ? withHebrewDate(formatDate(contact.birth_date), contact.birth_date) : formatDate(contact.birth_date)) : null,
              custom: { definitions: fields, values: { ...asCustomValues(contact.custom_fields), ...(await computedValues(orgId, "contact", [contact.id]))[contact.id] }, hebrewDates, builtins: { "builtin:type": contact.type_id } },
            }}
            terms={terms}
          />

          {companies ? <ContactCompaniesCard orgId={orgId} contactId={contact.id} canEdit={canEdit} items={companyLinks} options={companies} /> : null}

          <ContactRelationsCard
            orgId={orgId}
            contactId={contact.id}
            canEdit={canEdit}
            items={relations}
            choices={relationChoices(relationTypes)}
          />

          {npsSummary?.allowed ? (
            <NpsScoreCard
              orgId={orgId}
              contactId={contact.id}
              summary={npsSummary}
              respondedOnText={npsSummary.respondedOn ? formatDate(npsSummary.respondedOn) : null}
              canWrite={context.canWrite}
            />
          ) : null}

          {ticketSurvey ? (
            <Card aria-labelledby="contact-ticket-survey-title">
              <CardHeader id="contact-ticket-survey-title" title="שביעות רצון מפניות שירות" />
              <CardBody className="space-y-1 text-sm">
                <p className="text-md">{`אחרון: ${scoreText(ticketSurvey.latest)} (${formatDate(ticketSurvey.latestAt)})`}</p>
                <p className="text-ink-soft">{`ממוצע ${ticketSurvey.average} מתוך ${ticketSurvey.count === 1 ? "תשובה אחת" : `${ticketSurvey.count} תשובות`}`}</p>
              </CardBody>
            </Card>
          ) : null}

          {referral?.summary.allowed ? (
            <ReferralLinkCard
              orgId={orgId}
              contactId={contact.id}
              summary={referral.summary}
              url={referralLinkUrl}
              formName={referralForm?.name ?? null}
              forms={referral.forms.map((f) => ({ id: f.id, name: f.name }))}
              canWrite={context.canWrite}
            />
          ) : null}

          {billing ? <BillingCard orgId={orgId} recordId={contact.id} billing={billing} canEdit={canEdit} today={zoneDate(new Date(), context.org.timeZone)} /> : null}

          <TagPicker orgId={orgId} kind="contact" recordId={contact.id} allTags={tags} selectedIds={contact.tag_ids} canEdit={canEdit} />

          <div className="print:hidden">
            <RecordConsents
              orgId={orgId}
              subject={{ kind: "contact", id: contact.id }}
              canEdit={canEdit}
              hasPhone={Boolean(contact.phone_e164)}
              hasEmail={Boolean(contact.email?.trim())}
              canLift={isAdminRole(context.role)}
            />
          </div>

          {/* QUO-01: the contact's quotes, and a new one for whoever may edit the contact */}
          <RecordQuotesCard orgId={orgId} subject={{ kind: "contact", id: contact.id }} canCreate={hasQuotes && canEdit} />
          {/* ORD-01: the contact's orders while the orders module is on */}
          <RecordOrdersCard orgId={orgId} subject={{ kind: "contact", id: contact.id }} canCreate={canEdit} />
          {/* FLD-13: the custom object records linked to the contact (renders nothing while the business has no types) */}
          <LinkedCustomObjectsCard orgId={orgId} link={{ contactId: contact.id }} canAdd={canEdit} />
          {/* FSM-01: the assets installed at the contact */}
          <RecordAssetsCard orgId={orgId} subject={{ kind: "contact", id: contact.id }} canCreate={canEdit && context.canWrite} timeZone={context.org.timeZone} />
          {/* FSM-02: the service calls of the contact */}
          <RecordServiceCallsCard orgId={orgId} subject={{ kind: "contact", id: contact.id }} canCreate={canEdit && context.canWrite} timeZone={context.org.timeZone} />
          {/* SGN-02: documents sent from this contact for signature, and the signed PDFs */}
          <RecordSignaturesCard orgId={orgId} kind="contact" recordId={contact.id} canEdit={canEdit} phoneE164={contact.phone_e164} />
          {/* LIB-02: library items sent by a tracked link, and when the customer opened them */}
          <LibraryLinksCard orgId={orgId} record={{ kind: "contact", id: contact.id }} recipient={{ name, phoneE164: contact.phone_e164, email: contact.email }} canEditRecord={canEditRecordHint(context, contact.owner_id)} />
          {/* BIZ-05 */}
          <PrefillLinksCard orgId={orgId} record={{ kind: "contact", id: contact.id }} recipient={{ name, phoneE164: contact.phone_e164 }} canEditRecord={canEditRecordHint(context, contact.owner_id)} />
          {/* DOC-01: documents issued outside the system and recorded here */}
          <RecordDocumentsCard orgId={orgId} subject={{ kind: "contact", id: contact.id }} />
          {/* PAY-01: payments received and recorded here */}
          <RecordPaymentsCard orgId={orgId} subject={{ kind: "contact", id: contact.id }} />
          {/* LNK-02: a payment link for a free amount (hidden without a payment provider) */}
          <PaymentLinksCard orgId={orgId} source={{ kind: "contact", id: contact.id }} totalAgorot={null} canOpen />
          {/* PKG-01, PKG-02: the contact's punch cards and their balance */}
          <PunchCardsCard orgId={orgId} contactId={contact.id} timeZone={context.org.timeZone} />
          {/* SUB-01: the contact's recurring billings */}
          <RecurringBillingsCard orgId={orgId} customer={{ kind: "contact", id: contact.id }} timeZone={context.org.timeZone} />
          {/* COL-05: "לא למכור עד הסדרת חוב" */}
          <CustomerHoldCard orgId={orgId} subject={{ kind: "contact", id: contact.id }} />
          <CustomerPricesCard orgId={orgId} subject={{ kind: "contact", id: contact.id }} />
          {/* COL-03 answer (8) ב: the customer's payment promise (a contact of a company: on the company's card) */}
          <CustomerPromiseCard
            orgId={orgId}
            customer={{ kind: "contact", id: contact.id }}
            name={name}
            company={contact.company_id ? { id: contact.company_id, name: contact.companyName } : null}
          />
          {/* BAL-01: the customer's ledger (its company's contacts and deals too) */}
          <LedgerCard
            orgId={orgId}
            where={{ contact: contact.id, company: null }}
            from={(Array.isArray(lf) ? lf[0] : lf)}
            to={(Array.isArray(lt) ? lt[0] : lt)}
            keep={{ tl: (Array.isArray(tl) ? tl[0] : tl) }}
          />
          {/* BAL-04: the customer's statement link (a contact of a company: on the company's card) */}
          <StatementLinkCard
            orgId={orgId}
            customer={{ kind: "contact", id: contact.id }}
            company={contact.company_id ? { id: contact.company_id, name: contact.companyName } : null}
            recipient={{ name, phoneE164: contact.phone_e164, email: contact.email }}
          />
          {/* PTL-02..PTL-04: the customer's portal link (owners, admins, payment or document recorders; plan key customer_portal) */}
          <PortalLinkCard orgId={orgId} customer={{ kind: "contact", id: contact.id }} recipient={{ name, phoneE164: contact.phone_e164, email: contact.email }} />

          <RelatedDealsCard
            orgId={orgId}
            deals={deals}
            newDealQuery={context.canWrite ? `?contact=${contact.id}` : null}
            emptyText={`עוד אין ${terms.deal.plural} עם ${terms.contact.theSingular} ${byGender(terms.contact, "הזה", "הזאת")}.`}
            terms={terms}
          />

        </div>
      </div>
      {/* FXU-03: out of the way of the daily work, at the very end */}
      <div className="mt-8 flex flex-wrap items-center gap-3 border-t border-line pt-5 empty:hidden print:hidden">
        {context.canDelete ? (
          <TrashRecordButton noun={terms.contact.theSingular} action={trashContactAction.bind(null, orgId, contact.id)} />
        ) : null}
        {/* PRV-02 */}
        {isAdminRole(context.role) ? (
          <>
            <PersonExportLink orgId={orgId} kind="contact" id={contact.id} />
            {/* PRV-03 */}
            {context.canWrite ? <PersonEraseButton orgId={orgId} kind="contact" id={contact.id} listHref={paths.contacts(orgId)} /> : null}
          </>
        ) : null}
      </div>
    </>
  );
}

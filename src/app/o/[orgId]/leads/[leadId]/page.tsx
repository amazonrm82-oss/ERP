import { Suspense } from "react";

import { AiRecordCard } from "@/features/ai/components/ai-record-card";
import { aiDraftDefaults } from "@/features/ai/queries";

import { getBranchPicker } from "@/features/branches/queries";
import { branchName } from "@/features/branches/model";
import { RecordConsents } from "@/features/consents/components/record-consents";
import { RecordSignaturesCard } from "@/features/signatures/components/record-signatures-card";
import { LibraryLinksCard } from "@/features/library-links/components/library-links-card";
import { PrefillLinksCard } from "@/features/prefill-links/components/prefill-links-card";
import { createdLineText } from "@/features/imports/history";
import { ManualAutomationsButton } from "@/features/automations/components/manual-automations-button";
import { SendEmailButton } from "@/features/record-email/components/send-email-button";
import { SendSmsButton } from "@/features/record-sms/components/send-sms-button";
import { SendWhatsAppButton } from "@/features/record-whatsapp/components/send-whatsapp-button";
import { FollowButton } from "@/features/followers/components/follow-button";
import { ShareButton } from "@/features/record-shares/components/share-button";
import { getFollowState } from "@/features/followers/queries";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { ContactActions } from "@/components/contact-actions";
import { DoNotCallControl } from "@/features/do-not-call/components/do-not-call-control";
import { isDoNotCall } from "@/features/do-not-call/queries";
import { preferredContactChannel } from "@/features/contacts/preferences";
import { recordTemplateValues } from "@/features/whatsapp/templates";
import { ShareSummary } from "@/features/share/components/share-summary";
import { recordSummary } from "@/features/share/summary";
import { QuickNote } from "@/features/activities/components/quick-note";
import { TrashRecordButton } from "@/components/trash-record-button";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { CollapsibleCard } from "@/components/ui/collapsible-card";
import { PrintButton } from "@/features/print/components/print-button";
import { buttonClasses } from "@/components/ui/button";
import { BackIcon, UsersIcon } from "@/components/ui/icons";
import { MoreActions } from "@/components/ui/more-actions";
import { RecordStickyBar } from "@/features/record-card/components/record-sticky-bar";
import { LEAD_JUMP_LINKS, LEAD_SECTION_IDS } from "@/features/leads/jump-links";
import { PersonExportLink } from "@/features/privacy-export/components/person-export-link";
import { PersonEraseButton } from "@/features/privacy-erase/components/person-erase-button";
import { PrintHeader } from "@/features/print/components/print-header";
import { Timeline } from "@/features/activities/components/timeline";
import { RecordTasks } from "@/features/tasks/components/record-tasks";
import { whatsappListContext } from "@/features/whatsapp/templates";
import { RecordMeetings } from "@/features/meetings/components/record-meetings";
import { listFieldDefinitions } from "@/features/custom-fields/queries";
import { withFieldRefs } from "@/features/custom-fields/refs";
import { asCustomValues } from "@/features/custom-fields/types";
// FLD-12: the formula and roll-up values, under the user's RLS
import { computedValues } from "@/features/computed-fields/values-server";
import { trashLeadAction } from "@/features/leads/actions";
import { ConvertLeadPanel } from "@/features/leads/components/convert-lead-panel";
import { attributionRows } from "@/features/intake/attribution";
import { lockedFirstSource, mayChangeFirstSource, sourceRows } from "@/features/attribution/source";
import { getCardLayout } from "@/features/card-layout/queries";
import { LeadDetailsCard } from "@/features/leads/components/lead-details-card";
import { activeReasonNames } from "@/features/disqualify-reasons/queries";
import { LeadStatusForm } from "@/features/leads/components/lead-status-form";
import { TakeLeadButton } from "@/features/leads/components/take-lead-button";
import { leadDisplayName, statusTone } from "@/features/leads/display";
import { TakeOnlyLead } from "@/features/leads/components/take-only-lead";
import { getLead, getLeadLookups, getUnownedLead } from "@/features/leads/queries";
import { takeOffered } from "@/features/leads/take";
import { getRequestedProduct, requestedProductEnabled } from "@/features/requested-product/queries";
import { utmValues } from "@/features/leads/schema";
import { orgHasFeature } from "@/features/settings/queries";
import { canEditRecordHint, getOrgContext, getUserNames } from "@/features/shell/queries";
import { TagPicker } from "@/features/tags/components/tag-picker";
import { listTags } from "@/features/tags/queries";
import { formatDate, formatDateTime, telUrl } from "@/lib/format";
import { isUuid, paths } from "@/lib/paths";
import { RecordHistory } from "@/features/audit/components/record-history";
import { RecordFiles } from "@/features/files/components/record-files";
import { DuplicatesCard } from "@/features/merge/components/duplicates-card";
import { isAdminRole } from "@/features/settings/permissions";
import { editFocusParam } from "@/features/data-quality/completeness";
import { CompletenessCard } from "@/features/data-quality/components/completeness-card";
import { LeadScoreCard } from "@/features/lead-score/components/lead-score-card";
import { LeadReferralsCard } from "@/features/contact-relations/components/lead-referrals-card";
import { listLeadReferrals, listRelationTypes } from "@/features/contact-relations/queries";
import { REFERRAL_TYPE_KEY } from "@/features/contact-relations/types";
import { getOrgTerms } from "@/features/terminology/queries";
import { logRecordView } from "@/features/record-views/log-server";
import { byGender, withPrefixThe } from "@/features/terminology/terms";

// FLD-10: the tab title in the business's word
export async function generateMetadata({ params }: Pick<Props, "params">): Promise<Metadata> {
  const { orgId } = await params;
  return { title: (await getOrgTerms(orgId)).lead.singular };
}

type Props = {
  params: Promise<{ orgId: string; leadId: string }>;
  // REC-06: tl = the timeline filter; DQL-01: edit = open the details for editing at this input
  searchParams: Promise<{ tl?: string | string[]; edit?: string | string[] }>;
};

const linkClass = "font-medium text-accent underline underline-offset-4 hover:text-accent-strong";

export default async function LeadPage({ params, searchParams }: Props) {
  const [{ orgId, leadId }, { tl, edit }] = await Promise.all([params, searchParams]);
  const focus = editFocusParam(edit);
  const context = await getOrgContext(orgId);
  const { canWrite, canDelete } = context;
  if (!isUuid(leadId)) {
    notFound();
  }

  // 1080 א: every read that needs only the business, the person and the lead's id starts here together; the reads that
  // need the lead's row start right after it (below). Nothing here writes.
  const relationTypesRead = listRelationTypes(orgId);
  const [
    lead,
    lookups,
    fieldDefs,
    reasons,
    follow,
    cardLayout,
    terms,
    tags,
    productsEnabled,
    hasQuotes,
    branchPicker,
    aiDraftOn,
    hebrewDates,
    relationTypes,
    referrals,
  ] = await Promise.all([
    getLead(orgId, leadId),
    getLeadLookups(orgId),
    listFieldDefinitions(orgId, "lead"),
    activeReasonNames(orgId),
    getFollowState(orgId, { kind: "lead", id: leadId }, context.user.id),
    // FLD-08: the business's card layout (null = the default)
    getCardLayout(orgId, "lead"),
    // FLD-10: the business's words for leads, contacts and deals
    getOrgTerms(orgId),
    listTags(orgId),
    // LEAD-04: whether the plan has the product catalog
    requestedProductEnabled(orgId),
    // QUO-01
    orgHasFeature(orgId, "quotes"),
    // BRN-01
    getBranchPicker(orgId),
    // AI-04: the WhatsApp window offers an AI draft while AI is on (never to a viewer)
    aiDraftDefaults(orgId),
    // HEB-04: the Hebrew date beside the Gregorian one (plan key hebrew_dates)
    orgHasFeature(orgId, "hebrew_dates"),
    // CON-06: the business's relation types, and the contacts this lead referred
    relationTypesRead,
    relationTypesRead.then((types) => listLeadReferrals(orgId, leadId, types)),
  ]);
  if (!lead) {
    // SPD-01 (owner (186)-(188), (212) ב): an open lead nobody owns, offered to this person to take although the business's
    // record visibility does not show it to them: read it, take it, nothing else
    const unowned = await getUnownedLead(orgId, leadId);
    if (!unowned) notFound();
    // PRV-05: a view of the lead (logged only in sensitive information mode)
    await logRecordView(orgId, "lead", leadId);
    return <TakeOnlyLead orgId={orgId} lead={unowned} statuses={lookups.statuses} sources={lookups.sources} terms={terms} canWrite={canWrite} />;
  }
  // FLD-06 part B: the names of the record links and files this record holds, as this viewer may read them
  // LEAD-04: the requested product
  // PRV-05: a view of the lead (logged only in sensitive information mode); once, after the lead was found, as before
  const [fields, owners, requestedProduct, , computed, doNotCall] = await Promise.all([
    withFieldRefs(orgId, fieldDefs, [lead.custom_fields]),
    getUserNames([lead.owner_id]),
    getRequestedProduct(orgId, lead.requested_product_id),
    logRecordView(orgId, "lead", leadId),
    // FLD-12: the computed fields' values, added to the details card's custom values
    computedValues(orgId, "lead", [lead.id]),
    // CNS-12: the phone's "אל תתקשר" mark
    lead.phone_e164 ? isDoNotCall(orgId, "lead", lead.id) : Promise.resolve(false),
  ]);

  const name = leadDisplayName({ fullName: lead.full_name, email: lead.email, phone: lead.phone });
  const status = lookups.statuses.find((option) => option.id === lead.status_id);
  const isConverted = lead.converted_at !== null;
  // CON-06: the contacts this lead referred; added while the lead is not converted (then they live on its contact)
  const canRefer = canWrite && canEditRecordHint(context, lead.owner_id) && !isConverted;
  const referralType = relationTypes.find((type) => type.key === REFERRAL_TYPE_KEY && type.isActive) ?? null;

  return (
    <>
      {/* GAP-11: the card on paper (business name, printed at; the screen tools are left out) */}
      <PrintHeader orgName={context.org.name} timeZone={context.org.timeZone} />
      {/* the link back to the list, as PageHeader draws it (left out of the sticky part, to keep it small) */}
      <Link href={paths.leads(orgId)} className="mb-2 inline-flex items-center gap-1 text-sm text-ink-soft hover:text-ink print:hidden">
        <BackIcon className="size-4" />
        {terms.lead.plural}
      </Link>
      {/* issue #32 1.2 / 1.7 (owner 30 December 2026): the name, the status badge, the actions and the contact details (call,
          WhatsApp, and the "אימייל" link to the person's own mail program, before alone in a row under the header) stay in place
          while the page scrolls; 1.3: the jump links under them */}
      <RecordStickyBar
        links={LEAD_JUMP_LINKS}
        head={
          <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <h1 className="min-w-0 text-2xl font-title leading-tight text-balance break-words">{name}</h1>
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={statusTone(status)}>{status?.name ?? "ללא סטטוס"}</Badge>
              {/* issue #30: one main action ("שליחת אימייל"), one secondary ("מעקב"), and every other action of the card in
                  "עוד פעולות" (the same components; an action that opens a window opens it from there) */}
              {/* EML-02: an email to the customer from a template, with the record's and the library's files; its reads wait in
                  Suspense so the page renders first */}
              {context.canWrite ? (
                <Suspense fallback={null}>
                  <SendEmailButton
                    orgId={orgId}
                    kind="lead"
                    recordId={lead.id}
                    userName={context.user.displayName}
                    businessName={context.org.name}
                    timeZone={context.org.timeZone}
                    canManageTemplates={isAdminRole(context.role)}
                    primary
                  />
                </Suspense>
              ) : null}
              <FollowButton orgId={orgId} subject={{ kind: "lead", id: lead.id }} state={follow} />
              {/* in the sticky top part: the panel scrolls inside when the window is short (issue #32) */}
              <MoreActions panelClassName="sm:max-h-[calc(100dvh-8rem)] sm:overflow-y-auto">
                {/* SMS-02: an SMS to the customer from a template; its reads wait in Suspense too */}
                {context.canWrite ? (
                  <Suspense fallback={null}>
                    <SendSmsButton
                      orgId={orgId}
                      kind="lead"
                      recordId={lead.id}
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
                    <SendWhatsAppButton orgId={orgId} kind="lead" recordId={lead.id} timeZone={context.org.timeZone} />
                  </Suspense>
                ) : null}
                {/* REC-12: share the record with a member (owners, admins, team managers); its reads wait in Suspense */}
                <Suspense fallback={null}>
                  <ShareButton orgId={orgId} kind="lead" recordId={lead.id} role={context.role} userId={context.user.id} canWrite={context.canWrite} />
                </Suspense>
                {context.canWrite ? <Suspense fallback={null}><ManualAutomationsButton orgId={orgId} entity="lead" recordId={lead.id} /></Suspense> : null}
                {/* GAP-02: the person's card for the phone's contacts (moved here from the contact row, the same link) */}
                {telUrl(lead.phone_e164, lead.phone) || lead.email ? (
                  <a href={paths.vcard(orgId, "lead", lead.id)} download className={buttonClasses("secondary", "sm")}>
                    <UsersIcon className="size-4.5 text-accent" />
                    שמירה באנשי הקשר בטלפון
                  </a>
                ) : null}
                {/* GAP-04: the record's summary to send outside the system */}
                <ShareSummary
                  text={recordSummary(name, [
                    ["טלפון", lead.phone],
                    ["אימייל", lead.email],
                    ["חברה", lead.company_name],
                    ["תפקיד", lead.job_title],
                    ["פנייה", lead.message],
                  ])}
                />
                <PrintButton />
              </MoreActions>
            </div>
          </header>
        }
      >
        <div className="mt-2 empty:hidden print:hidden">
          <ContactActions phone={lead.phone} phoneE164={lead.phone_e164} email={lead.email}
            callLog={context.canWrite ? { orgId, subject: { kind: "lead", id: lead.id }, name } : undefined}
            whatsappLog={
              context.canWrite
                ? {
                    orgId,
                    subject: { kind: "lead", id: lead.id },
                    name,
                    values: recordTemplateValues({ fullName: lead.full_name, gender: lead.gender }, context),
                    ai: aiDraftOn ? { kind: "lead", recordId: lead.id, tone: aiDraftOn.tone } : undefined,
                  }
                : undefined
            }
            preferred={preferredContactChannel(lead.preferred_channel)}
            doNotCall={doNotCall}
          />
          {lead.phone_e164 ? (
            <div className="mt-2">
              <DoNotCallControl
                orgId={orgId}
                kind="lead"
                id={lead.id}
                marked={doNotCall}
                canMark={canWrite && canEditRecordHint(context, lead.owner_id)}
                canUnmark={context.canWrite && isAdminRole(context.role)}
              />
            </div>
          ) : null}
        </div>
      </RecordStickyBar>
      {/* SPD-01: a lead nobody has goes to the first one who takes it */}
      {takeOffered({ ownerId: lead.owner_id, statusKind: status?.kind }, canWrite) ? (
        <div className="mb-5 flex flex-col gap-2 rounded-lg border border-line bg-surface p-4 sm:flex-row sm:items-center sm:justify-between print:hidden">
          <p className="text-sm text-ink-soft">אין אחראי עדיין. מי שלוקח ראשון הופך לאחראי.</p>
          <TakeLeadButton orgId={orgId} leadId={lead.id} leadName={name} size="sm" className="sm:items-end" />
        </div>
      ) : null}
      {context.canWrite ? <QuickNote orgId={orgId} subject={{ kind: "lead", id: lead.id }} className="mb-5 lg:hidden print:hidden" /> : null}

      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
        {/* On phones the record's own details come before its history. */}
        <div className="order-2 space-y-5 lg:order-1">
          {/* issue #32 1.3: "פעילות" */}
          <div id={LEAD_SECTION_IDS.activity}>
            <Timeline orgId={orgId} subject={{ kind: "lead", id: lead.id }} canWrite={canWrite} filter={tl} chatImport={canEditRecordHint(context, lead.owner_id)} />
          </div>
          {/* GAP-11: the files list prints (names, dates, uploaders); the card hides itself on paper when empty */}
          {/* issue #32 1.3: "מסמכים" */}
          <div id={LEAD_SECTION_IDS.documents} className="empty:hidden">
            <Suspense fallback={null}>
              <RecordFiles orgId={orgId} subject={{ kind: "lead", id: lead.id }} canWrite={context.canWrite} userId={context.user.id} isAdmin={isAdminRole(context.role)} />
            </Suspense>
          </div>
          <div className="space-y-5 print:hidden empty:hidden">
            <Suspense fallback={null}>
              <DuplicatesCard orgId={orgId} type="lead" id={lead.id} canMerge={context.canDelete} />
            </Suspense>
            <Suspense fallback={null}>
              <RecordHistory orgId={orgId} entityType="leads" entityId={lead.id} />
            </Suspense>
          </div>
        </div>

        <div className="order-1 space-y-5 lg:order-2">
          {/* issue #32 1.1 (owner 30 December 2026): the lead's details, its status, tasks and meetings first; then the rest in its old order */}
          {/* issue #32 1.3: "פרטים" */}
          <div id={LEAD_SECTION_IDS.details}>
            <LeadDetailsCard
              layout={cardLayout}
              key={focus ?? "view"}
              focus={focus}
              orgId={orgId}
              canWrite={canWrite}
              sources={lookups.sources}
              lead={{
                id: lead.id,
                fullName: lead.full_name,
                phone: lead.phone,
                email: lead.email,
                companyName: lead.company_name,
                sourceId: lead.source_id,
                message: lead.message,
                // an old reason left on a lead that is no longer "not relevant" is not shown (RVW-9)
                disqualifyReason: status?.kind === "disqualified" ? lead.disqualify_reason : null,
                ownerName: lead.owner_id ? (owners.get(lead.owner_id) ?? null) : null,
                // GAP-12: an imported record shows its original creation day first
                createdAtText: createdLineText(formatDateTime(lead.created_at), lead.original_created_on ? formatDate(lead.original_created_on) : null),
                lastContactText: lead.last_contacted_at ? formatDateTime(lead.last_contacted_at) : null,
                custom: { definitions: fields, values: { ...asCustomValues(lead.custom_fields), ...computed[lead.id] }, hebrewDates, builtins: { "builtin:status": lead.status_id, "builtin:source": lead.source_id } },
                attribution: attributionRows(lead),
                campaign: lead.campaign,
                budgetAgorot: lead.budget_agorot,
                utm: utmValues(lead.utm),
                requestedProduct: { enabled: productsEnabled, product: requestedProduct },
                preferredChannel: lead.preferred_channel,
                preferredChannelSource: lead.preferred_channel_source,
                preferredLocale: lead.preferred_locale,
                gender: lead.gender,
                branch: { id: lead.branch_id, name: branchName(branchPicker.options, lead.branch_id), pick: branchPicker.pick, options: branchPicker.options },
                // SEG-02 / DQL-04
                lastSource: lead.last_source_at
                  ? sourceRows({
                      name: lead.last_source_id ? (lookups.sources.find((source) => source.id === lead.last_source_id)?.name ?? null) : null,
                      campaign: lead.last_campaign,
                      utm: lead.last_utm,
                      atText: formatDateTime(lead.last_source_at),
                    })
                  : [],
                firstSourceLock: mayChangeFirstSource(context.role) ? null : lockedFirstSource({ sourceId: lead.source_id, campaign: lead.campaign, utm: lead.utm }),
              }}
              terms={terms}
            />
          </div>

          {isConverted ? (
            <Card aria-labelledby="converted-title">
              <CardHeader id="converted-title" title={`${terms.lead.theSingular} ${byGender(terms.lead, "הומר", "הומרה")}`} />
              <CardBody>
                <p className="text-md text-ink-soft">
                  {byGender(terms.lead, "הומר", "הומרה")} בתאריך {formatDate(lead.converted_at)}.
                </p>
                <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-md">
                  {lead.converted_contact_id ? (
                    <Link href={paths.contact(orgId, lead.converted_contact_id)} className={linkClass}>
                      {withPrefixThe("ל", terms.contact)}
                    </Link>
                  ) : null}
                  {lead.converted_deal_id ? (
                    <Link href={paths.deal(orgId, lead.converted_deal_id)} className={linkClass}>
                      {withPrefixThe("ל", terms.deal)}
                    </Link>
                  ) : null}
                </p>
              </CardBody>
            </Card>
          ) : canWrite ? (
            <Card aria-labelledby="status-title" className="print:hidden">
              <CardHeader id="status-title" title="סטטוס והמרה" />
              <CardBody className="space-y-5">
                <LeadStatusForm
                  key={lead.status_id}
                  orgId={orgId}
                  leadId={lead.id}
                  currentStatusId={lead.status_id}
                  statuses={lookups.statuses}
                  reasons={reasons}
                />
                <div className="border-t border-line pt-5">
                  {/* QUO-01: a quote is made from a contact or a deal; a lead is converted first */}
                  {hasQuotes ? (
                    <p className="mb-3 text-sm text-ink-soft">
                      רוצים לשלוח הצעת מחיר? קודם ממירים את {terms.lead.theSingular} ל{terms.contact.singular} ו{terms.deal.singular}, ואז יוצרים את ההצעה
                      מ{terms.deal.theSingular}.
                    </p>
                  ) : null}
                  <ConvertLeadPanel
                    orgId={orgId}
                    leadId={lead.id}
                    defaultDealName={lead.full_name ?? lead.company_name ?? ""}
                    hasCompany={Boolean(lead.company_name)}
                    terms={terms}
                  />
                </div>
              </CardBody>
            </Card>
          ) : null}

          {/* issue #32 1.3: "משימות ופגישות" */}
          <div id={LEAD_SECTION_IDS.tasks} className="space-y-5 empty:hidden">
            <Suspense fallback={null}>
              <RecordTasks orgId={orgId} subject={{ kind: "lead", id: lead.id }} canWrite={context.canWrite} whatsapp={whatsappListContext(context)} />
            </Suspense>
            <Suspense fallback={null}>
              <RecordMeetings orgId={orgId} subject={{ kind: "lead", id: lead.id }} canWrite={context.canWrite} timeZone={context.org.timeZone} userId={context.user.id} />
            </Suspense>
          </div>
          {/* issue #32 1.3: "עוד", the side column's other sections; 1.4: the secondary ones collapsed (CollapsibleCard), open
              by themselves while they hold something */}
          <div id={LEAD_SECTION_IDS.more} className="space-y-5 empty:hidden">
            {/* AI-03: the record's AI helper (summary); its read waits in Suspense */}
            <CollapsibleCard titleId="ai-card-title">
              <Suspense fallback={null}>
                <AiRecordCard orgId={orgId} kind="lead" recordId={lead.id} role={context.role} canWrite={context.canWrite} userId={context.user.id} canEdit={canEditRecordHint(context, lead.owner_id)} timeZone={context.org.timeZone} />
              </Suspense>
            </CollapsibleCard>

            {/* DQL-01: a converted lead lives on as its contact and deal */}
            {!isConverted ? (
              <div className="print:hidden empty:hidden">
                <Suspense fallback={null}>
                  <CompletenessCard orgId={orgId} type="lead" id={lead.id} editBase={canWrite && canEditRecordHint(context, lead.owner_id) ? paths.lead(orgId, lead.id) : null} />
                </Suspense>
              </div>
            ) : null}

            {/* LEAD-05: shown only while the business has an active score rule */}
            <div className="empty:hidden">
              <Suspense fallback={null}>
                <LeadScoreCard orgId={orgId} leadId={lead.id} />
              </Suspense>
            </div>

            <CollapsibleCard titleId="lead-referrals-title" hasContent={referrals.length > 0}>
              {!isConverted || referrals.length > 0 ? (
                <LeadReferralsCard
                  orgId={orgId}
                  leadId={lead.id}
                  canEdit={canRefer}
                  items={referrals}
                  phrase={referralType?.name ?? null}
                />
              ) : null}
            </CollapsibleCard>

            <CollapsibleCard titleId={`tags-${lead.id}`} hasContent={lead.tag_ids.length > 0}>
              <TagPicker
                orgId={orgId}
                kind="lead"
                recordId={lead.id}
                allTags={tags}
                selectedIds={lead.tag_ids}
                canEdit={canEditRecordHint(context, lead.owner_id)}
              />
            </CollapsibleCard>

            {/* SGN-02: documents sent from this lead for signature, and the signed PDFs */}
            <CollapsibleCard titleId={`signatures-${lead.id}`}>
              <Suspense fallback={null}>
                <RecordSignaturesCard orgId={orgId} kind="lead" recordId={lead.id} canEdit={canEditRecordHint(context, lead.owner_id)} phoneE164={lead.phone_e164} />
              </Suspense>
            </CollapsibleCard>
            {/* LIB-02: library items sent by a tracked link, and when the customer opened them */}
            <CollapsibleCard titleId={`library-links-${lead.id}`}>
              <Suspense fallback={null}>
                <LibraryLinksCard orgId={orgId} record={{ kind: "lead", id: lead.id }} recipient={{ name, phoneE164: lead.phone_e164, email: lead.email }} canEditRecord={canEditRecordHint(context, lead.owner_id)} />
              </Suspense>
            </CollapsibleCard>
            {/* BIZ-05 */}
            <CollapsibleCard titleId={`prefill-links-${lead.id}`}>
              <Suspense fallback={null}>
                <PrefillLinksCard orgId={orgId} record={{ kind: "lead", id: lead.id }} recipient={{ name, phoneE164: lead.phone_e164 }} canEditRecord={canEditRecordHint(context, lead.owner_id)} />
              </Suspense>
            </CollapsibleCard>

            <CollapsibleCard titleId="record-consents-title" className="print:hidden">
              <Suspense fallback={null}>
                <RecordConsents
                  orgId={orgId}
                  subject={{ kind: "lead", id: lead.id }}
                  canEdit={canEditRecordHint(context, lead.owner_id)}
                  hasPhone={Boolean(lead.phone_e164)}
                  hasEmail={Boolean(lead.email?.trim())}
                  canLift={isAdminRole(context.role)}
                />
              </Suspense>
            </CollapsibleCard>
          </div>
        </div>
      </div>
      {/* FXU-03: out of the way of the daily work, at the very end */}
      <div className="mt-8 flex flex-wrap items-center gap-3 border-t border-line pt-5 empty:hidden print:hidden">
        {canDelete ? <TrashRecordButton noun={terms.lead.theSingular} action={trashLeadAction.bind(null, orgId, lead.id)} /> : null}
        {/* PRV-02 */}
        {isAdminRole(context.role) ? (
          <>
            <PersonExportLink orgId={orgId} kind="lead" id={lead.id} />
            {/* PRV-03 */}
            {context.canWrite ? <PersonEraseButton orgId={orgId} kind="lead" id={lead.id} listHref={paths.leads(orgId)} /> : null}
          </>
        ) : null}
      </div>
    </>
  );
}

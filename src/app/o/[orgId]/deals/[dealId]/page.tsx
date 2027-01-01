import { LinkedCustomObjectsCard } from "@/features/custom-objects/components/linked-records-card";
import { Suspense } from "react";

import { AiRecordCard } from "@/features/ai/components/ai-record-card";
import { aiDraftDefaults } from "@/features/ai/queries";

import { getBranchPicker } from "@/features/branches/queries";
import { branchName } from "@/features/branches/model";
import { TextLink } from "@/components/ui/text-link";

import { getOrgTerms } from "@/features/terminology/queries";
import { createdLineText } from "@/features/imports/history";
import { ManualAutomationsButton } from "@/features/automations/components/manual-automations-button";
import { SendEmailButton } from "@/features/record-email/components/send-email-button";
import { SendSmsButton } from "@/features/record-sms/components/send-sms-button";
import { SendWhatsAppButton } from "@/features/record-whatsapp/components/send-whatsapp-button";
import { WhatsappButton } from "@/features/whatsapp/components/whatsapp-button";
import { recordTemplateValues } from "@/features/whatsapp/templates";
import { byGender } from "@/features/terminology/terms";
import { FollowButton } from "@/features/followers/components/follow-button";
import { ShareButton } from "@/features/record-shares/components/share-button";
import { getFollowState } from "@/features/followers/queries";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { TrashRecordButton } from "@/components/trash-record-button";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { CollapsibleCard } from "@/components/ui/collapsible-card";
import { BackIcon } from "@/components/ui/icons";
import { MoreActions } from "@/components/ui/more-actions";
import { RecordStickyBar } from "@/features/record-card/components/record-sticky-bar";
import { DEAL_JUMP_LINKS, DEAL_SECTION_IDS } from "@/features/deals/jump-links";
import { PrintButton } from "@/features/print/components/print-button";
import { PrintHeader } from "@/features/print/components/print-header";
import { Timeline } from "@/features/activities/components/timeline";
import { ShareSummary } from "@/features/share/components/share-summary";
import { recordSummary } from "@/features/share/summary";
import { RecordTasks } from "@/features/tasks/components/record-tasks";
import { whatsappListContext } from "@/features/whatsapp/templates";
import { RecordMeetings } from "@/features/meetings/components/record-meetings";
import { listFieldDefinitions } from "@/features/custom-fields/queries";
import { withFieldRefs } from "@/features/custom-fields/refs";
import { asCustomValues } from "@/features/custom-fields/types";
// FLD-12: the formula and roll-up values, under the user's RLS
import { computedValues } from "@/features/computed-fields/values-server";
import { listCompanyOptions } from "@/features/companies/queries";
import { getOrgModules } from "@/features/modules/queries";
import { trashDealAction } from "@/features/deals/actions";
import { DealContactsCard } from "@/features/deal-contacts/components/deal-contacts-card";
import { dealContactExclude } from "@/features/deal-contacts/options";
import { listDealContactRoles, listDealContacts } from "@/features/deal-contacts/queries";
import { activeLossReasons, listLossReasons } from "@/features/deal-loss-reasons/queries";
import { getCardLayout } from "@/features/card-layout/queries";
import { DealDetailsCard } from "@/features/deals/components/deal-details-card";
import { agorotInput, BILLING_KIND_LABELS, billingKindOf, recurringText, shownRecurringAmount } from "@/features/deals/recurring";
import { DealSnoozeForm } from "@/features/deals/components/deal-snooze-form";
import { DealStageForm } from "@/features/deals/components/deal-stage-form";
import { DEAL_STATUS } from "@/features/deals/display";
import { getDeal, getDealLinks, listPipelines } from "@/features/deals/queries";
import { DealContinuationCard } from "@/features/deals/components/deal-continuation-card";
import { copyCurrencyNotice, skippedNotice } from "@/features/deals/copy";
import { stageTone } from "@/features/deals/stage-colors";
import { isSnoozed } from "@/features/deals/snooze";
import { getDealAttention } from "@/features/deals/stuck";
import { DEFAULT_CALENDAR_SETTINGS } from "@/features/calendar-days/holidays";
import { getCalendarSettings } from "@/features/calendar-days/queries";
import { closeWindowSetup } from "@/features/deals/close-window";
import { listMembers } from "@/features/settings/queries";
import { canEditRecordHint, getOrgContext } from "@/features/shell/queries";
import { TagPicker } from "@/features/tags/components/tag-picker";
import { listTags } from "@/features/tags/queries";
import { formatDate, formatDateTime, formatMoney, zoneDate } from "@/lib/format";
import { isUuid, paths } from "@/lib/paths";
import { RecordHistory } from "@/features/audit/components/record-history";
import { RecordFiles } from "@/features/files/components/record-files";
import { DealProfitCard } from "@/features/expenses/components/deal-profit-card";
import { canEditCatalog, canViewCosts } from "@/features/permissions/keys";
import { getMyPermissions } from "@/features/permissions/queries";
import { readDealLineCosts, readProductCosts } from "@/features/product-costs/queries";
import { isAdminRole } from "@/features/settings/permissions";
import { editFocusParam } from "@/features/data-quality/completeness";
import { CompletenessCard } from "@/features/data-quality/components/completeness-card";
import { DealLinesCard } from "@/features/deal-lines/components/deal-lines-card";
import { ApprovalCard } from "@/features/approvals/components/quote-approval-card";
import { BillingFromDealButton } from "@/features/recurring-billing/components/billing-forms";
import { billingFromDealTexts } from "@/features/recurring-billing/texts";
import { recurringBillingPath } from "@/features/recurring-billing/paths";
import { getDealBillingId, getRecurringAccess } from "@/features/recurring-billing/queries";
import { RecordQuotesCard } from "@/features/quotes/components/record-quotes-card";
import { RecordOrdersCard } from "@/features/orders/components/record-orders-card";
import { DealProjectsCard } from "@/features/projects/components/deal-projects-card";
import { RecordAssetsCard } from "@/features/field-service/components/record-assets-card";
import { RecordServiceCallsCard } from "@/features/field-service/components/record-service-calls-card";
import { RecordSignaturesCard } from "@/features/signatures/components/record-signatures-card";
import { LibraryLinksCard } from "@/features/library-links/components/library-links-card";
import { RecordDocumentsCard } from "@/features/documents/components/record-documents-card";
import { RecordPaymentsCard } from "@/features/payments/components/record-payments-card";
import { CommissionSplitsCard } from "@/features/commissions/components/splits-card";
import { issueDocumentOffered } from "@/features/invoicing/queries";
import { getOrdersAccess } from "@/features/orders/access";
import { getProjectsAccess } from "@/features/projects/queries";
import { quoteAmountMark } from "@/features/quotes/accept-deal";
import { getQuoteNumberDisplay } from "@/features/quotes/queries";
import { getDealPricing, listDealLines } from "@/features/deal-lines/queries";
import { orgHasFeature } from "@/features/settings/queries";
import { dealForeignView } from "@/features/deal-currency/view";
import { DealChecklistSection } from "@/features/stage-checklists/components/deal-checklist-section";
import { DealScriptsSection } from "@/features/call-scripts/components/deal-scripts-section";
import { ForecastCategorySection } from "@/features/forecast-categories/components/forecast-category-section";
import { logRecordView } from "@/features/record-views/log-server";

// FLD-10: the tab title in the business's word
export async function generateMetadata({ params }: Pick<Props, "params">): Promise<Metadata> {
  const { orgId } = await params;
  return { title: (await getOrgTerms(orgId)).deal.singular };
}

type Props = {
  params: Promise<{ orgId: string; dealId: string }>;
  // REC-06: tl = the timeline filter
  // DEAL-11: copy_fields = the custom fields a copy left out (keys, or "all")
  // DEAL-12: copy_currency = "ils" when a copy of a foreign deal went in shekels
  searchParams: Promise<{ tl?: string | string[]; edit?: string | string[]; copy_fields?: string | string[]; copy_currency?: string | string[] }>;
};

export default async function DealPage({ params, searchParams }: Props) {
  const [{ orgId, dealId }, { tl, edit, copy_fields: copyFields, copy_currency: copyCurrency }] = await Promise.all([params, searchParams]);
  // DQL-01: open the details for editing at this input
  const focus = editFocusParam(edit);
  const context = await getOrgContext(orgId);
  if (!isUuid(dealId)) {
    notFound();
  }
  // 1080 א: every read that needs only the business, the person and the deal's id starts here together; the reads
  // that need the deal's row start right after it (below). Nothing here writes.
  // CON-03 follow-up: the business's list of roles names each linked contact's role
  const contactRolesRead = listDealContactRoles(orgId);
  const [
    deal,
    fieldDefs,
    tags,
    follow,
    contactRoles,
    dealContacts,
    lossReasons,
    cardLayout,
    terms,
    modules,
    ordersAccess,
    issueOffered,
    granted,
    recurringAccess,
    pipelines,
    lines,
    hasProducts,
    hasDiscounts,
    hasQuotes,
    branchPicker,
    hasDealCurrency,
  ] = await Promise.all([
    getDeal(orgId, dealId),
    listFieldDefinitions(orgId, "deal"),
    listTags(orgId),
    getFollowState(orgId, { kind: "deal", id: dealId }, context.user.id),
    contactRolesRead,
    contactRolesRead.then((roles) => listDealContacts(orgId, dealId, roles)),
    listLossReasons(orgId),
    // FLD-08: the business's card layout (null = the default)
    getCardLayout(orgId, "deal"),
    // FLD-10: the business's words for deals and contacts
    getOrgTerms(orgId),
    // LEAD-08: with companies switched off the deal's company field is left out (null)
    getOrgModules(orgId),
    // DEAL-04 wave 2: the close window also offers the deal's order while the orders module is on
    getOrdersAccess(orgId),
    // DEAL-04 / DOC-07: and the deal's issue page while the person may issue
    context.canWrite ? issueDocumentOffered(orgId) : Promise.resolve(false),
    getMyPermissions(orgId),
    // SUB-03: a won deal with recurring lines gives a recurring billing in one click (whoever records payments, pro and up)
    getRecurringAccess(orgId),
    // DEAL-11: the pipelines for a new deal (writers only)
    context.canWrite ? listPipelines(orgId) : Promise.resolve(null),
    listDealLines(orgId, dealId),
    orgHasFeature(orgId, "products"),
    orgHasFeature(orgId, "discounts"),
    // QUO-01
    orgHasFeature(orgId, "quotes"),
    // BRN-01
    getBranchPicker(orgId),
    // DEAL-12: the currency choice on the edit form
    orgHasFeature(orgId, "deal_currency"),
  ]);
  if (!deal) {
    notFound();
  }
  const canEdit = canEditRecordHint(context, deal.owner_id);
  // PRD-06: the cost kept on each line, and its product's cost in the catalog today, only for those who see costs; RLS
  // applies the same rule. A line's cost can be changed only on an open deal (the database locks a closed one).
  const seesCosts = canViewCosts(context.role, granted);
  const lineProductIds = lines.flatMap((line) => (line.productId ? [line.productId] : []));
  // FLD-06 part B: the names of the record links and files this record holds, as this viewer may read them
  // PRV-05: a view of the deal (logged only in sensitive information mode); once, after the deal was found, as before
  const [
    fields,
    aiDraftOn,
    ,
    editorLists,
    links,
    linesPricing,
    lineCostReads,
    attentionRows,
    dealBillingId,
    amountQuote,
    computed,
  ] = await Promise.all([
    withFieldRefs(orgId, fieldDefs, [deal.custom_fields]),
    // AI-04 (705) א: the WhatsApp window to the deal's contact offers an AI draft while AI is on (never to a viewer)
    // review L6: a failed read of the switch offers no draft and never breaks the page
    deal.contactWhatsapp ? aiDraftDefaults(orgId) : Promise.resolve(null),
    logRecordView(orgId, "deal", deal.id),
    canEdit
      ? Promise.all([modules.companies ? listCompanyOptions(orgId) : [], listMembers(orgId), getCalendarSettings(orgId)])
      : null,
    // DEAL-11: the deal this one continues and its follow-ups
    getDealLinks(orgId, deal.id, deal.previous_deal_id),
    // DLI-01, PL-03: the day, the VAT and the customer's price list the lines are priced by
    getDealPricing(orgId, { contactId: deal.contact_id, companyId: deal.company_id }, lines, context.org.timeZone),
    seesCosts && lines.length > 0
      ? Promise.all([
          readDealLineCosts(
            orgId,
            lines.map((line) => line.id),
          ),
          lineProductIds.length > 0 ? readProductCosts(orgId, lineProductIds) : Promise.resolve(new Map<string, number>()),
        ])
      : null,
    deal.status === "open" ? getDealAttention(orgId, [deal.id]) : null,
    recurringAccess.inPlan && deal.status === "won" ? getDealBillingId(orgId, deal.id) : null,
    // QUO-13: the amount is an accepted quote's total (deals.amount_quote_id): its number, as the caller reads it
    deal.amount_quote_id ? getQuoteNumberDisplay(orgId, deal.amount_quote_id) : undefined,
    // FLD-12: the computed fields' values, added to the details card's custom values
    computedValues(orgId, "deal", [deal.id]),
  ]);
  const [companyOptions, members, calendar] = editorLists ?? [[], [], DEFAULT_CALENDAR_SETTINGS];
  const companies = modules.companies ? companyOptions : null;
  // DEAL-04: the close window of a move into a won stage; the onboarding task goes to an active member who writes
  const closeWindow = {
    ...closeWindowSetup(
      members.filter((m) => m.status === "active" && m.role !== "viewer").map((m) => ({ value: m.userId, label: m.name })),
      context.org.timeZone,
      calendar,
      context.user.id,
    ),
    orders: ordersAccess.on,
    issueDocument: context.canWrite && issueOffered,
    // DEAL-04 (owner 1112 א): "פתיחת פרויקט" while the projects module is on and the person writes
    projects: context.canWrite && context.role !== "viewer" && (await getProjectsAccess(orgId)).on,
  };
  const [keptCosts, catalogCosts] = lineCostReads ?? [null, null];
  const lineCosts =
    keptCosts && catalogCosts
      ? Object.fromEntries(
          lines.map((line) => [
            line.id,
            { cost: keptCosts.get(line.id) ?? null, catalog: line.productId ? (catalogCosts.get(line.productId) ?? null) : null },
          ]),
        )
      : null;
  const canEditCosts = seesCosts && canEdit && context.canWrite && hasProducts && deal.status === "open";
  // DEAL-11: right after a copy, the custom fields it could not carry
  const copyNotice = [skippedNotice(copyFields, fields), copyCurrencyNotice(copyCurrency)].filter(Boolean).join(" ") || null;
  const attention = attentionRows ? attentionRows[deal.id] : undefined;
  const today = zoneDate(new Date(), context.org.timeZone);
  const hasRecurringLines = lines.some((line) => line.billing !== null && line.billing !== "one_time");
  const stage = deal.stages.find((option) => option.id === deal.stage_id);
  const status = DEAL_STATUS[deal.status];
  const amount = deal.amount_agorot;
  // DEAL-03: the picked reason by its current name; else the stored text (old free text, or a deleted reason)
  const lossReason = lossReasons.find((reason) => reason.id === deal.lost_reason_id) ?? null;
  const lossOptions = activeLossReasons(lossReasons);

  return (
    <>
      {/* GAP-11: the card on paper (business name, printed at; the screen tools are left out) */}
      <PrintHeader orgName={context.org.name} timeZone={context.org.timeZone} />
      {/* the link back to the list, as PageHeader drew it (left out of the sticky part, to keep it small) */}
      <Link href={paths.deals(orgId)} className="mb-2 inline-flex items-center gap-1 text-sm text-ink-soft hover:text-ink print:hidden">
        <BackIcon className="size-4" />
        {terms.deal.plural}
      </Link>
      {/* issue #32 1.2 (owner 30 December 2026): the name, the status badge and the actions stay in place while the page
          scrolls, with the WhatsApp button to the deal's contact (the deal's contact details) under them; 1.3: the jump links */}
      <RecordStickyBar
        links={DEAL_JUMP_LINKS}
        head={
          <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <div className="min-w-0">
              <h1 className="text-2xl font-title leading-tight text-balance break-words">{deal.name}</h1>
              {deal.pipelineName ? <p className="mt-1 text-md text-ink-soft">{`תהליך המכירה "${deal.pipelineName}"`}</p> : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={status.tone}>{status.label}</Badge>
              {/* issue #32 1.6, the lead card's pattern (issue #30): one main action ("שליחת אימייל"), one secondary ("מעקב"),
                  and every other action of the card in "עוד פעולות" (the same components; an action that opens a window opens it
                  from there) */}
              {/* EML-02: an email to the customer from a template, with the record's and the library's files; its reads wait in
                  Suspense so the page renders first */}
              {context.canWrite ? (
                <Suspense fallback={null}>
                  <SendEmailButton
                    orgId={orgId}
                    kind="deal"
                    recordId={deal.id}
                    userName={context.user.displayName}
                    businessName={context.org.name}
                    timeZone={context.org.timeZone}
                    canManageTemplates={isAdminRole(context.role)}
                    primary
                  />
                </Suspense>
              ) : null}
              <FollowButton orgId={orgId} subject={{ kind: "deal", id: deal.id }} state={follow} />
              {/* in the sticky top part: the panel scrolls inside when the window is short (issue #32) */}
              <MoreActions panelClassName="sm:max-h-[calc(100dvh-8rem)] sm:overflow-y-auto">
                {/* SMS-02: an SMS to the customer from a template; its reads wait in Suspense too */}
                {context.canWrite ? (
                  <Suspense fallback={null}>
                    <SendSmsButton
                      orgId={orgId}
                      kind="deal"
                      recordId={deal.id}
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
                    <SendWhatsAppButton orgId={orgId} kind="deal" recordId={deal.id} timeZone={context.org.timeZone} />
                  </Suspense>
                ) : null}
                {/* REC-12: share the record with a member (owners, admins, team managers); its reads wait in Suspense */}
                <Suspense fallback={null}>
                  <ShareButton orgId={orgId} kind="deal" recordId={deal.id} role={context.role} userId={context.user.id} canWrite={context.canWrite} />
                </Suspense>
                {context.canWrite ? <Suspense fallback={null}><ManualAutomationsButton orgId={orgId} entity="deal" recordId={deal.id} /></Suspense> : null}
                {dealBillingId ? (
                  <TextLink href={recurringBillingPath(orgId, dealBillingId)} className="text-sm">
                    החיוב החוזר
                  </TextLink>
                ) : recurringAccess.canManage && deal.status === "won" && hasRecurringLines ? (
                  <BillingFromDealButton orgId={orgId} dealId={deal.id} texts={billingFromDealTexts(terms)} />
                ) : null}
                {/* GAP-04: the record's summary to send outside the system (before in its own row under the header) */}
                <ShareSummary
                  text={recordSummary(deal.name, [
                    [terms.contact.singular, deal.contactName],
                    ["טלפון", deal.contactPhone],
                    ["חברה", deal.companyName],
                    ["שלב", stage?.name],
                    ["סכום", amount ? formatMoney(amount) : null],
                    ["תאריך סגירה צפוי", deal.expected_close_date ? formatDate(deal.expected_close_date) : null],
                    ["הכנסה חוזרת", recurringText(deal.billing_kind, shownRecurringAmount(deal.recurring_amount_agorot, deal.recurring_amount_auto))],
                    ["תאריך חידוש", deal.renewal_date ? formatDate(deal.renewal_date) : null],
                  ])}
                />
                <PrintButton />
              </MoreActions>
            </div>
          </header>
        }
      >
        <div className="mt-2 empty:hidden print:hidden">
          {/* AI-04 (705) א: a WhatsApp message to the deal's contact (WA-01's window), with the AI draft written from the
              deal; (708) א logged on the deal's and the contact's timelines */}
          {context.canWrite && deal.contactWhatsapp ? (
            <WhatsappButton
              phoneE164={deal.contactWhatsapp.phoneE164}
              orgId={orgId}
              subject={{ kind: "deal", id: deal.id }}
              name={deal.contactName ?? deal.contactWhatsapp.fullName ?? ""}
              values={recordTemplateValues(
                { firstName: deal.contactWhatsapp.firstName, fullName: deal.contactWhatsapp.fullName, gender: deal.contactWhatsapp.gender },
                context,
              )}
              ai={aiDraftOn ? { kind: "deal", recordId: deal.id, tone: aiDraftOn.tone } : undefined}
              logContactId={deal.contactWhatsapp.id}
            />
          ) : null}
        </div>
      </RecordStickyBar>

      {copyNotice ? (
        <p role="status" className="mb-4 rounded-md bg-warning-soft px-3 py-2.5 text-sm text-warning">
          {copyNotice}
        </p>
      ) : null}
      {attention && (attention.stuck || attention.noNextStep) ? (
        <p role="status" className="mb-4 flex flex-wrap items-center gap-2 rounded-md bg-warning-soft px-3 py-2.5 text-sm text-warning">
          <span className="font-semibold">{attention.stuck ? `${terms.deal.theSingular} ${byGender(terms.deal, "תקוע", "תקועה")}:` : "אין צעד הבא:"}</span>
          <span>{attention.text}.</span>
          <span>{attention.stuck
              ? `כדאי לקדם ${byGender(terms.deal, "אותו", "אותה")}, לדחות ${byGender(terms.deal, "אותו", "אותה")} לתאריך או לסגור.`
              : "כדאי לקבוע משימה הבאה או לתעד מה קרה."}</span>
        </p>
      ) : null}

      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
        {/* On phones the record's own details come before its history. */}
        <div className="order-2 space-y-5 lg:order-1">
          {/* APR / DSC-02 (owner (572) ב, (574) א): a discount above the person's ceiling waits for an approval before the
              deal is won (nothing when no rule applies and nothing was asked) */}
          <div className="empty:hidden">
            <Suspense fallback={null}>
              <ApprovalCard orgId={orgId} type="deal" id={deal.id} />
            </Suspense>
          </div>
          <DealLinesCard
            orgId={orgId}
            dealId={deal.id}
            dealValue={{
              kind: deal.billing_kind,
              auto: deal.amount_auto === true,
              source: deal.amount_source,
              recurringAuto: deal.recurring_amount_auto === true,
              recurringAgorot: shownRecurringAmount(deal.recurring_amount_agorot, deal.recurring_amount_auto),
            }}
            lines={lines}
            pricing={linesPricing}
            canEdit={canEdit}
            features={{ products: hasProducts, discounts: hasDiscounts }}
            canCreateProducts={hasProducts && context.canWrite && canEditCatalog(context.role, granted)}
            costs={lineCosts}
            canEditCosts={canEditCosts}
          />
          {/* QUO-01: the deal's quotes, and a new one for whoever may edit the deal */}
          <Suspense fallback={null}>
            <RecordQuotesCard orgId={orgId} subject={{ kind: "deal", id: deal.id }} canCreate={hasQuotes && canEdit} />
          </Suspense>
          {/* ORD-01: the deal's orders while the orders module is on */}
          {/* SGN-02: documents sent from this deal for signature, and the signed PDFs; issue #32 1.4: collapsed (CollapsibleCard),
              open by itself while the card marks it holds something */}
          <CollapsibleCard titleId={`signatures-${deal.id}`}>
            <Suspense fallback={null}>
              <RecordSignaturesCard orgId={orgId} kind="deal" recordId={deal.id} canEdit={canEdit} />
            </Suspense>
          </CollapsibleCard>
          {/* LIB-02: library items sent by a tracked link, and when the customer opened them; issue #32 1.4: collapsed */}
          <CollapsibleCard titleId={`library-links-${deal.id}`}>
            <Suspense fallback={null}>
              <LibraryLinksCard orgId={orgId} record={{ kind: "deal", id: deal.id }} recipient={{ name: null, phoneE164: null, email: null }} canEditRecord={canEdit} />
            </Suspense>
          </CollapsibleCard>
          <Suspense fallback={null}>
            <RecordOrdersCard orgId={orgId} subject={{ kind: "deal", id: deal.id }} canCreate={canEdit} dealWon={deal.status === "won"} />
          </Suspense>
          {/* PRJ-01: the deal's projects while the projects module is on */}
          <Suspense fallback={null}>
            <DealProjectsCard orgId={orgId} dealId={deal.id} dealWon={deal.status === "won"} canCreate={canEdit} />
          </Suspense>
          {/* FLD-13: the custom object records linked to the deal (renders nothing while the business has no types) */}
          <Suspense fallback={null}>
            <LinkedCustomObjectsCard orgId={orgId} link={{ dealId: deal.id }} canAdd={canEdit} />
          </Suspense>
          {/* FSM-01: the assets installed on the deal */}
          <Suspense fallback={null}>
            <RecordAssetsCard orgId={orgId} subject={{ kind: "deal", id: deal.id }} canCreate={canEdit && context.canWrite} timeZone={context.org.timeZone} />
            {/* FSM-02: the service calls of the deal */}
            <RecordServiceCallsCard orgId={orgId} subject={{ kind: "deal", id: deal.id }} canCreate={canEdit && context.canWrite} timeZone={context.org.timeZone} />
          </Suspense>
          {/* DOC-01: documents issued outside the system and recorded here */}
          <Suspense fallback={null}>
            <RecordDocumentsCard orgId={orgId} subject={{ kind: "deal", id: deal.id }} />
          </Suspense>
          {/* PAY-01: payments received and recorded here */}
          <Suspense fallback={null}>
            <RecordPaymentsCard orgId={orgId} subject={{ kind: "deal", id: deal.id }} />
          </Suspense>
          {/* EXP-02: revenue less product costs less the deal's expenses, for whoever sees costs (renders nothing otherwise) */}
          <Suspense fallback={null}>
            <DealProfitCard orgId={orgId} dealId={deal.id} />
          </Suspense>
          {/* CMS-03: the commission split (only with the commissions key); owner (931) ב: owners and admins split it;
              issue #32 1.4: collapsed, open by itself while a share is set */}
          <CollapsibleCard titleId={`splits-${deal.id}`}>
            <Suspense fallback={null}>
              <CommissionSplitsCard
                orgId={orgId}
                dealId={deal.id}
                ownerId={deal.owner_id}
                mayEdit={context.canWrite && (context.role === "owner" || context.role === "admin")}
                teamId={deal.team_id}
                viewer={{ userId: context.user.id, role: context.role }}
              />
            </Suspense>
          </CollapsibleCard>
          {/* issue #32 1.3: "פעילות" */}
          <div id={DEAL_SECTION_IDS.activity}>
            <Suspense fallback={null}>
              <Timeline orgId={orgId} subject={{ kind: "deal", id: deal.id }} canWrite={context.canWrite} filter={tl} chatImport={canEdit} />
            </Suspense>
          </div>
          {/* GAP-11: the files list prints (names, dates, uploaders); the card hides itself on paper when empty */}
          {/* issue #32 1.3: "מסמכים" */}
          <div id={DEAL_SECTION_IDS.documents} className="empty:hidden">
            <Suspense fallback={null}>
              <RecordFiles orgId={orgId} subject={{ kind: "deal", id: deal.id }} canWrite={context.canWrite} userId={context.user.id} isAdmin={isAdminRole(context.role)} />
            </Suspense>
          </div>
          <div className="space-y-5 print:hidden empty:hidden">
            <Suspense fallback={null}>
              <RecordHistory orgId={orgId} entityType="deals" entityId={deal.id} />
            </Suspense>
          </div>
        </div>

        <div className="order-1 space-y-5 lg:order-2">
          {/* issue #32 1.1 (owner 30 December 2026): the deal's details, its stage, tasks and meetings first; then the rest in its
              old order */}
          {/* issue #32 1.3: "פרטים" */}
          <div id={DEAL_SECTION_IDS.details}>
            <DealDetailsCard
              layout={cardLayout}
              key={focus ?? "view"}
              focus={focus}
              orgId={orgId}
              canEdit={canEdit}
              companies={companies}
              lossReasons={lossOptions}
              deal={{
                id: deal.id,
                name: deal.name,
                status: deal.status,
                contactId: deal.contact_id,
                contactName: deal.contactName,
                companyId: deal.company_id,
                companyName: deal.companyName,
                lostReason: lossReason?.name ?? deal.lost_reason,
                lossReason: lossReason ? { id: lossReason.id, name: lossReason.name } : null,
                competitor: deal.competitor,
                branch: { id: deal.branch_id, name: branchName(branchPicker.options, deal.branch_id), pick: branchPicker.pick, options: branchPicker.options },
                amountText: formatMoney(amount),
                // a one-time deal's 0 is "empty" (DEAL-07): left empty, a deal made recurring gets its first-year value
                amountInput: amount === 0 && !deal.billing_kind ? "" : agorotInput(amount),
                // DEAL-12: a foreign amount, shown beside its shekel value and the rate it was worked out at
                foreign: dealForeignView(deal.foreign_currency, deal.foreign_amount, deal.fx_rate, deal.fx_rate_on),
                currencyOffered: hasDealCurrency || deal.foreign_currency !== null,
                amountAuto: deal.amount_auto === true,
                amountSource: deal.amount_source,
                amountQuoteMark: amountQuote === undefined ? null : quoteAmountMark(amountQuote),
                expectedCloseDate: deal.expected_close_date,
                expectedCloseText: deal.expected_close_date ? formatDate(deal.expected_close_date) : null,
                recurring: {
                  kind: deal.billing_kind,
                  kindText: BILLING_KIND_LABELS[billingKindOf(deal.billing_kind)],
                  amountText: recurringText(deal.billing_kind, shownRecurringAmount(deal.recurring_amount_agorot, deal.recurring_amount_auto)),
                  amountInput: agorotInput(shownRecurringAmount(deal.recurring_amount_agorot, deal.recurring_amount_auto)),
                  amountAuto: deal.recurring_amount_auto === true,
                  startDate: deal.recurring_start_date,
                  startText: deal.recurring_start_date ? formatDate(deal.recurring_start_date) : null,
                  renewalDate: deal.renewal_date,
                  renewalText: deal.renewal_date ? formatDate(deal.renewal_date) : null,
                },
                // DEAL-04: a day the close window picked is kept at midday, so the day is shown, not the hour
                closedAtText: deal.closed_at ? formatDate(zoneDate(new Date(deal.closed_at), context.org.timeZone)) : null,
                ownerName: deal.ownerName,
                // GAP-12: an imported record shows its original creation day first
                createdAtText: createdLineText(formatDateTime(deal.created_at), deal.original_created_on ? formatDate(deal.original_created_on) : null),
                custom: { definitions: fields, values: { ...asCustomValues(deal.custom_fields), ...computed[deal.id] }, builtins: { "builtin:stage": deal.stage_id, "builtin:pipeline": deal.pipeline_id } },
              }}
              terms={terms}
            />
          </div>

          <Card aria-labelledby="deal-stage-title">
            <CardHeader id="deal-stage-title" title="שלב" />
            <CardBody>
              <p className="flex flex-wrap items-center gap-2 text-md">
                {stage ? <Badge tone={stageTone(stage)}>{stage.name}</Badge> : <span className="font-medium">ללא שלב</span>}
                <span className="text-ink-soft">{formatMoney(amount)}</span>
              </p>
              {canEdit ? (
                <DealStageForm
                  key={deal.stage_id}
                  orgId={orgId}
                  dealId={deal.id}
                  dealName={deal.name}
                  currentStageId={deal.stage_id}
                  stages={deal.stages}
                  lossReasons={lossOptions}
                  competitor={deal.competitor}
                  lossReason={lossReason ? { id: lossReason.id, name: lossReason.name } : null}
                  closeWindow={closeWindow}
                  amountAgorot={amount}
                  ownerId={deal.owner_id}
                />
              ) : null}
              {canEdit && deal.status === "open" ? (
                <DealSnoozeForm
                  orgId={orgId}
                  dealId={deal.id}
                  snoozedUntil={deal.snoozed_until}
                  snoozed={isSnoozed(deal.snoozed_until, today)}
                  today={today}
                  timeZone={context.org.timeZone}
                />
              ) : null}
            </CardBody>
          </Card>

          {/* issue #32 1.3: "משימות ופגישות" */}
          <div id={DEAL_SECTION_IDS.tasks} className="space-y-5 empty:hidden">
            <Suspense fallback={null}>
              <RecordTasks orgId={orgId} subject={{ kind: "deal", id: deal.id }} canWrite={context.canWrite} whatsapp={whatsappListContext(context)} />
            </Suspense>
            <Suspense fallback={null}>
              <RecordMeetings orgId={orgId} subject={{ kind: "deal", id: deal.id }} canWrite={context.canWrite} timeZone={context.org.timeZone} userId={context.user.id} />
            </Suspense>
          </div>

          {/* issue #32 1.3: "עוד", the side column's other sections; 1.4: the secondary ones collapsed (CollapsibleCard), open
              by themselves while they hold something; the AI assistant always starts collapsed (owner) */}
          <div id={DEAL_SECTION_IDS.more} className="space-y-5 empty:hidden">
            {/* AI-03: the record's AI helper (summary); its read waits in Suspense */}
            <CollapsibleCard titleId="ai-card-title">
              <Suspense fallback={null}>
                <AiRecordCard
                  orgId={orgId}
                  kind="deal"
                  recordId={deal.id}
                  role={context.role}
                  canWrite={context.canWrite}
                  userId={context.user.id}
                  canEdit={canEdit}
                  timeZone={context.org.timeZone}
                  deal={{
                    name: deal.name,
                    amountAgorot: amount,
                    ownerId: deal.owner_id,
                    stageKind: stage?.kind ?? null,
                    closeWindow,
                    lossReasons: lossOptions,
                    competitor: deal.competitor,
                    lossReason: lossReason ? { id: lossReason.id, name: lossReason.name } : null,
                    term: terms.deal,
                  }}
                />
              </Suspense>
            </CollapsibleCard>

            {/* PLB-01: the current stage's checklist (only with the plan key and items); its reads wait in Suspense */}
            {stage && stage.kind === "open" && deal.status === "open" ? (
              <Suspense fallback={null}>
                <DealChecklistSection orgId={orgId} dealId={deal.id} stageId={stage.id} stageName={stage.name} canEdit={canEdit && context.canWrite} />
              </Suspense>
            ) : null}
            {/* PLB-02: the call scripts and objection answers of the current stage (only with the plan key); shown only while
                the stage has scripts, so it opens with them */}
            <CollapsibleCard titleId="deal-scripts-title" hasContent>
              {stage && deal.status === "open" ? (
                <Suspense fallback={null}>
                  <DealScriptsSection orgId={orgId} stageId={stage.id} stageName={stage.name} />
                </Suspense>
              ) : null}
            </CollapsibleCard>
            {/* GOL-05: the rep's forecast category (only with the plan key, open deals); open while a category is set */}
            <CollapsibleCard titleId="deal-forecast-title" hasContent={Boolean(deal.forecast_category)}>
              {deal.status === "open" ? (
                <Suspense fallback={null}>
                  <ForecastCategorySection orgId={orgId} dealId={deal.id} value={deal.forecast_category} canEdit={canEdit && context.canWrite} />
                </Suspense>
              ) : null}
            </CollapsibleCard>
            {/* DQL-01: what is still missing matters while the deal is open */}
            <div className="print:hidden empty:hidden">
              {deal.status === "open" ? <Suspense fallback={null}><CompletenessCard orgId={orgId} type="deal" id={deal.id} editBase={canEdit ? paths.deal(orgId, deal.id) : null} /></Suspense> : null}
            </div>
            <DealContactsCard
              orgId={orgId}
              dealId={deal.id}
              canEdit={canEdit}
              items={dealContacts}
              roles={contactRoles}
              exclude={dealContactExclude(
                dealContacts.map((item) => item.contactId),
                deal.contact_id,
              )}
              terms={terms}
            />

            {/* open while the deal continues another or has follow-ups */}
            <CollapsibleCard titleId="deal-continuation-title" hasContent={Boolean(links.previous) || links.followUps.length > 0}>
              <DealContinuationCard
                orgId={orgId}
                deal={{ id: deal.id, name: deal.name, pipelineId: deal.pipeline_id, stageName: stage?.name ?? null, stageOpen: stage?.kind === "open" }}
                links={links}
                pipelines={pipelines}
              />
            </CollapsibleCard>

            <CollapsibleCard titleId={`tags-${deal.id}`} hasContent={deal.tag_ids.length > 0}>
              <TagPicker orgId={orgId} kind="deal" recordId={deal.id} allTags={tags} selectedIds={deal.tag_ids} canEdit={canEdit} />
            </CollapsibleCard>
          </div>
        </div>
      </div>
      {/* FXU-03: out of the way of the daily work, at the very end */}
      <div className="mt-8 border-t border-line pt-5 empty:hidden print:hidden">
        {context.canDelete ? <TrashRecordButton noun={terms.deal.theSingular} action={trashDealAction.bind(null, orgId, deal.id)} /> : null}
      </div>
    </>
  );
}

import type { Metadata } from "next";
import { listBranchOptions } from "@/features/branches/queries";
import { AdReportLinkCard } from "@/features/ad-report-links/components/ad-report-link-card";
import { recordTypeNames } from "@/lib/record-types";
import { notFound } from "next/navigation";

import { buttonClasses } from "@/components/ui/button";
import { FormError } from "@/components/ui/feedback";
import { PageHeader } from "@/components/ui/page-header";
import { listPipelines } from "@/features/deals/queries";
import { buildReport } from "@/features/reports/build";
import { ReportBody } from "@/features/reports/components/report-body";
import { ForecastOverdueDeals } from "@/features/reports/components/forecast-overdue";
import { getOverdueActionsSetup } from "@/features/reports/forecast-overdue-server";
import { ReportFilters } from "@/features/reports/components/report-filters";
import { PunchDaysForm } from "@/features/reports/components/punch-days-form";
import { getPunchReportDays } from "@/features/reports/punch-days-server";
import { findReport, reportRoleAllows, reportTexts } from "@/features/reports/definitions";
import { getOrgTerms } from "@/features/terminology/queries";
import { canViewCosts } from "@/features/permissions/keys";
import { seesBalances } from "@/features/balances/queries";
import { getCollectionAccess } from "@/features/collection/queries";
import { getMyPermissions } from "@/features/permissions/queries";
import { canExport, filtersQuery, reportFilters } from "@/features/reports/request";
import { withReportShape } from "@/features/reports/schemas";
import { PDF_FROM_PERSONAL } from "@/features/plans/pdf-quota";
import { listMembers, orgHasFeature, orgPdfQuotaZero } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { formatDate, zonedIso } from "@/lib/format";
import { paths } from "@/lib/paths";

type Props = {
  params: Promise<{ orgId: string; report: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { orgId, report } = await params;
  const definition = findReport(report);
  // FLD-10: in the business's words
  return { title: definition ? reportTexts(definition, await getOrgTerms(orgId)).title : "דוח" };
}

export default async function ReportPage({ params, searchParams }: Props) {
  const { orgId, report } = await params;
  const definition = findReport(report);
  if (!definition) {
    notFound();
  }
  const context = await getOrgContext(orgId);
  // PRM-01: extra permissions (export)
  const granted = await getMyPermissions(orgId);
  // PKG-07 (owner (118) ב): a report for owners, admins and managers does not exist for anyone else
  if (!reportRoleAllows(definition, context.role)) {
    notFound();
  }
  // DLI-06: a report about costs does not exist for someone who may not see costs
  if (definition.costs && !canViewCosts(context.role, granted)) {
    notFound();
  }
  // QUO-17: a report of a plan capability does not exist while the business does not have it
  if (definition.feature && !(await orgHasFeature(orgId, definition.feature))) {
    notFound();
  }
  // BAL-03: a report about customers' balances does not exist for someone who does not open a ledger
  if (definition.balances && !(await seesBalances(orgId))) {
    notFound();
  }
  // COL-06: the collection report does not exist for someone who does not open the collection screen
  if (definition.collection && !(await getCollectionAccess(orgId)).canOpen) {
    notFound();
  }
  const filters = reportFilters(definition, await searchParams);
  // PKG-07 (owner (117) ב): the user's kept "expiring" window
  const punchDays = definition.key === "punch_cards" ? await getPunchReportDays(orgId) : undefined;

  const [view, members, pipelines, branchOptions] = await Promise.all([
    // COL-06: the link to the debt aging report only for those who may open it
    withReportShape(async () =>
      buildReport(orgId, definition.key, filters, {
        balances: definition.collection ? await seesBalances(orgId) : false,
        // SEG-03, owner (65) ד: the link to the campaign costs page for those who may view costs
        costs: definition.key === "campaign_roi" ? canViewCosts(context.role, granted) : false,
        punchDays,
      }),
    ),
    definition.filters.includes("owner") ? listMembers(orgId) : Promise.resolve([]),
    definition.filters.includes("pipeline") ? listPipelines(orgId) : Promise.resolve([]),
    // BRN-02 (544 א): the branches, hidden ones too (records keep them)
    definition.filters.includes("branch") ? listBranchOptions(orgId) : Promise.resolve([]),
  ]);
  // GOL-04: the overdue deals of the forecast, with a new date, a win or a loss for those the user may change
  const overdue = view.ok && view.value.overdueDeals ? view.value.overdueDeals : null;
  const overdueSetup = overdue && overdue.length > 0 ? await getOverdueActionsSetup(context, overdue) : null;
  const overdueTotal = view.ok ? (view.value.overdueTotal ?? 0) : 0;
  const owners = members
    .filter((m) => m.status === "active" && m.role !== "viewer")
    .map((m) => ({ value: m.userId, label: m.userId === context.user.id ? `${m.name} (אני)` : m.name }));
  const { period } = filters;
  // FLD-10: the title and description in the business's words
  const [texts, pdfZero] = await Promise.all([getOrgTerms(orgId).then((terms) => reportTexts(definition, terms)), orgPdfQuotaZero(orgId)]);
  const periodText = definition.filters.includes("period")
    ? `${formatDate(zonedIso(period.fromDate, "12:00:00"))} עד ${formatDate(zonedIso(period.toDate, "12:00:00"))}`
    : "מצב נוכחי";

  return (
    <>
      <PageHeader
        title={texts.title}
        description={`${texts.description} ${periodText}.`}
        back={{ href: paths.reports(orgId), label: "כל הדוחות" }}
        actions={
          canExport(context.role, granted) ? (
            <div className="flex flex-wrap gap-2">
              <a href={`${paths.report(orgId, definition.key)}/export?${filtersQuery(filters)}&format=xlsx`} className={buttonClasses("secondary", "sm")} download>
                ייצוא ל-Excel
              </a>
              <a href={`${paths.report(orgId, definition.key)}/export?${filtersQuery(filters)}`} className={buttonClasses("secondary", "sm")} download>
                ייצוא ל-CSV
              </a>
              {/* RPT-02: made on our server for this export, counted in the monthly PDF quota; no download attribute, so a refusal
                  (the month's quota, too many this minute) shows as a readable page and the file still downloads (attachment) */}
              {pdfZero ? (
                // owner (337) א: no PDF in a plan whose PDF quota is zero; the export route still refuses
                <span className="inline-flex items-center gap-2 text-sm text-ink-soft">
                  <span className={buttonClasses("secondary", "sm")} aria-disabled="true">
                    ייצוא ל-PDF
                  </span>
                  {PDF_FROM_PERSONAL}
                </span>
              ) : (
                <a href={`${paths.report(orgId, definition.key)}/export?${filtersQuery(filters)}&format=pdf`} className={buttonClasses("secondary", "sm")}>
                  ייצוא ל-PDF
                </a>
              )}
            </div>
          ) : null
        }
      />
      {punchDays !== undefined ? <PunchDaysForm orgId={orgId} days={punchDays} /> : null}
      <ReportFilters
        filters={definition.filters}
        period={{ key: period.key, fromDate: period.fromDate, toDate: period.toDate }}
        ownerId={filters.ownerId ?? ""}
        ownerLabel={definition.ownerLabel}
        owners={owners}
        pipelineId={filters.pipelineId ?? ""}
        pipelines={pipelines.map((p) => ({ value: p.id, label: p.isDefault ? `${p.name} (ברירת מחדל)` : p.name }))}
        pipelineEmptyLabel={definition.key === "funnel" ? "ברירת המחדל" : "כל תהליכי המכירה"}
        branchId={filters.branchId ?? ""}
        branches={branchOptions.map((b) => ({ value: b.id, label: b.isActive ? b.name : `${b.name} (כבוי)` }))}
      />
      {view.ok ? (
        <ReportBody
          view={view.value}
          replace={overdue ? { "overdue-deals": <ForecastOverdueDeals orgId={orgId} deals={overdue} total={overdueTotal} setup={overdueSetup} /> } : {}}
        />
      ) : (
        <FormError message={view.message} />
      )}
      {/* ADS-06 (owner (790) א): owners and admins share a stored snapshot of this period's numbers by a secret link */}
      {definition.key === "ad_performance" && view.ok && (context.role === "owner" || context.role === "admin") ? (
        <div className="mt-6">
          <AdReportLinkCard
            orgId={orgId}
            range={{ from: period.from, to: period.to }}
            periodText={periodText}
            leadsWord={recordTypeNames("lead", await getOrgTerms(orgId)).plural}
            costsShared={canViewCosts(context.role, granted)}
          />
        </div>
      ) : null}
    </>
  );
}

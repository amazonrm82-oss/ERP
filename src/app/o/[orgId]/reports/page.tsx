import type { Metadata } from "next";
import Link from "next/link";

import { Tabs } from "@/components/ui/tabs";
import { agencyReportsPath } from "@/features/agency-reports/public";
import { FormError } from "@/components/ui/feedback";
import { PageHeader } from "@/components/ui/page-header";
import { leaderboardPath } from "@/features/forecast-categories/categories";
import { ScreenHelp } from "@/features/guide/components/screen-help";
import { canSeeCleanup } from "@/features/data-quality/cleanup";
import { cleanupPath, toCompletePath } from "@/features/data-quality/paths";
import { documentsPath } from "@/features/documents/paths";
import { paymentsPath } from "@/features/payments/paths";
import { ManagerDashboard } from "@/features/reports/components/manager-dashboard";
import { getDashboard } from "@/features/reports/dashboard";
import { reportTexts } from "@/features/reports/definitions";
import { visibleReports } from "@/features/reports/visible-server";
import { ReportQuestion } from "@/features/reports/components/report-question";
import { aiFilterOffered } from "@/features/list-filters/ai-filter-offered";
import { customReportsPath } from "@/features/report-builder/paths";
import { reportSchedulesPath } from "@/features/report-schedules/paths";
import { getOrgTerms } from "@/features/terminology/queries";
import { withReportShape } from "@/features/reports/schemas";
import { getExpensesAccess } from "@/features/expenses/access";
import { expensesPath } from "@/features/expenses/paths";
import { orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { MonthlySummaryCard } from "@/features/monthly-summary/components/monthly-summary-card";
import { getMonthlySummary } from "@/features/monthly-summary/queries";
import { summaryMonth } from "@/features/monthly-summary/summary";
import { isAdminRole } from "@/features/settings/permissions";
import { zoneDate } from "@/lib/format";
import { paths } from "@/lib/paths";

export const metadata: Metadata = { title: "דוחות" };

export default async function ReportsPage({
  params,
  searchParams,
}: {
  params: Promise<{ orgId: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { orgId } = await params;
  const { role, org } = await getOrgContext(orgId);
  // DLI-06, BAL-03, COL-06, QUO-17, LEAD-08: the reports this person may open (shared with AI-08's question)
  const reports = await visibleReports(orgId, role);
  // LST-09: the money lists, each while the plan has its key (owner, 21 October 2026: reached from here and the record cards)
  const [hasDocuments, hasPayments, hasCustomReports, hasLeaderboard, hasAgencyReports, aiQuestion] = await Promise.all([
    orgHasFeature(orgId, "documents"),
    orgHasFeature(orgId, "payments"),
    // RPT-04: the report builder and the saved reports
    orgHasFeature(orgId, "custom_reports"),
    // GOL-05: the leaderboard for an office screen
    orgHasFeature(orgId, "forecast_categories"),
    // CHN-02: the monthly report to a client (owners and admins; owner (1000) ב: its own key only)
    (async () => isAdminRole(role) && (await orgHasFeature(orgId, "agency_reports")))(),
    // AI-08: a question in free language, while AI is on and open and the person is not a viewer
    aiFilterOffered(orgId),
  ]);
  // EXP-01: the expenses screen (plan key, module switch, cost rights)
  const expenses = await getExpensesAccess(orgId);
  // FLD-10: report titles in the business's words
  const terms = await getOrgTerms(orgId);
  // MNY-06: what the system did this month (or an earlier month from ?month=YYYY-MM), owners and admins only
  const today = zoneDate(new Date(), org.timeZone);
  const month = summaryMonth((await searchParams)?.month, today);
  const summary = isAdminRole(role) ? await getMonthlySummary(orgId, month) : null;
  // the dashboard is for people who manage others; reps get the reports list
  const dashboard = role === "owner" || role === "admin" || role === "manager" ? await withReportShape(() => getDashboard(orgId, role === "owner" || role === "admin" ? { unteamed: { timeZone: org.timeZone } } : {})) : null;

  return (
    <>
      <PageHeader
        title="דוחות"
        description="כל דוח מציג רק את הרשומות שמותר לכם לראות."
        actions={<ScreenHelp orgId={orgId} screen="reports" />}
      />
      {/* issue #30: the report pages as one row of tabs that scrolls sideways (the same links, in the same order) */}
      <Tabs
        label="דוחות"
        className="mb-5"
        items={[
          ...(hasCustomReports ? [{ href: customReportsPath(orgId), label: "דוחות מותאמים", current: false }] : []),
          // MNY-01
          { href: paths.moneyWaiting(orgId), label: "כסף שמחכה", current: false },
          { href: paths.goals(orgId), label: "יעדים", current: false },
          ...(hasLeaderboard ? [{ href: leaderboardPath(orgId), label: "לוח תוצאות", current: false }] : []),
          ...(hasAgencyReports ? [{ href: agencyReportsPath(orgId), label: "דוח חודשי ללקוח", current: false }] : []),
          // RPT-03
          { href: reportSchedulesPath(orgId), label: "דוחות מתוזמנים", current: false },
          // DQL-01
          { href: toCompletePath(orgId), label: "רשומות להשלמה", current: false },
          // DQL-03
          ...(canSeeCleanup(role) ? [{ href: cleanupPath(orgId), label: "הצעות ניקוי", current: false }] : []),
          ...(hasDocuments ? [{ href: documentsPath(orgId), label: "מסמכים חשבונאיים", current: false }] : []),
          ...(hasPayments ? [{ href: paymentsPath(orgId), label: "תשלומים", current: false }] : []),
          // EXP-01: the expenses, while the plan holds them, the module is on and the person sees costs
          ...(expenses.on && expenses.seesCosts ? [{ href: expensesPath(orgId), label: "הוצאות", current: false }] : []),
        ]}
      />
      {summary?.ok && summary.value ? <MonthlySummaryCard data={summary.value} terms={terms} today={today} basePath={paths.reports(orgId)} /> : null}
      {/* a failed read never breaks the page: one short line, the rest of the reports still open */}
      {summary && !summary.ok ? <p className="mb-6 text-md text-ink-soft">{summary.message}</p> : null}
      {dashboard?.ok ? <ManagerDashboard dashboard={dashboard.value} orgId={orgId} /> : null}
      {dashboard && !dashboard.ok ? <FormError message={dashboard.message} className="mb-6" /> : null}
      {aiQuestion ? <ReportQuestion orgId={orgId} /> : null}
      <h2 className="mb-3 text-lg font-semibold">כל הדוחות</h2>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {reports.map((report) => (
          <li key={report.key}>
            <Link
              href={paths.report(orgId, report.key)}
              className="block h-full rounded-lg border border-line bg-surface p-4 hover:border-accent hover:bg-accent-soft/40"
            >
              <span className="block font-semibold">{reportTexts(report, terms).title}</span>
              <span className="mt-1 block text-md text-ink-soft">{reportTexts(report, terms).description}</span>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

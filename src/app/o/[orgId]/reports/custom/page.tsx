import type { Metadata } from "next";

import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/feedback";
import { LockedState } from "@/components/ui/locked-state";
import { PageHeader } from "@/components/ui/page-header";
import { ListCard } from "@/components/ui/table";
import { SHARE_ROLE_LABELS, VIEW_LABELS } from "@/features/report-builder/catalog";
import { objectLabels } from "@/features/report-builder/labels";
import { customReportPath, dashboardsPath, reportBuilderPath } from "@/features/report-builder/paths";
import { listCustomReports, reportBuilderAccess } from "@/features/report-builder/queries";
import { isAdminRole } from "@/features/settings/permissions";
import { getOrgContext } from "@/features/shell/queries";
import { getOrgTerms } from "@/features/terminology/queries";
import { paths } from "@/lib/paths";

export const metadata: Metadata = { title: "דוחות מותאמים" };

/** RPT-04: the saved reports the person reads, and the way into the builder. */
export default async function CustomReportsPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const context = await getOrgContext(orgId);
  const access = await reportBuilderAccess(orgId);
  const back = { href: paths.reports(orgId), label: "כל הדוחות" };
  if (!access.customReports) {
    return (
      <>
        <PageHeader title="דוחות מותאמים" back={back} />
        <LockedState title="בונה הדוחות אינו כלול בחבילה הנוכחית" description="בעלי העסק רואים את החבילות ב&quot;הגדרות > חבילה ושימוש&quot;." />
      </>
    );
  }
  const canManage = isAdminRole(context.role) && context.canWrite;
  const [reports, terms] = await Promise.all([listCustomReports(orgId), getOrgTerms(orgId)]);
  const labels = objectLabels(terms);
  return (
    <>
      <PageHeader
        title="דוחות מותאמים"
        description="דוחות שבניתם בעצמכם. כל דוח מציג רק את הרשומות שמותר לצופה לראות."
        back={back}
        actions={
          <span className="flex flex-wrap gap-2">
            {access.dashboards ? (
              <ButtonLink href={dashboardsPath(orgId)} variant="secondary" size="sm">
                דשבורדים
              </ButtonLink>
            ) : null}
            <ButtonLink href={reportBuilderPath(orgId)} size="sm">
              {canManage ? "דוח חדש" : "בונה הדוחות"}
            </ButtonLink>
          </span>
        }
      />
      {reports.length === 0 ? (
        <EmptyState
          title="אין עדיין דוחות שמורים"
          description={canManage ? "בנו דוח: בחרו מה סופרים, לפי מה מקבצים ואיך להציג, ושמרו אותו." : "כשבעלי העסק ישתפו איתכם דוח, הוא יופיע כאן."}
        />
      ) : (
        <ul className="grid gap-2">
          {reports.map((report) => (
            <li key={report.id}>
              <ListCard
                href={customReportPath(orgId, report.id)}
                title={report.name}
                subtitle={report.spec ? `${labels[report.spec.object]} · ${VIEW_LABELS[report.spec.view]}` : "הגדרות הדוח לא תקינות"}
                meta={
                  canManage ? (
                    <span className="text-sm text-ink-soft">
                      {report.sharedRoles.length > 0 ? `משותף עם ${report.sharedRoles.map((r) => SHARE_ROLE_LABELS[r]).join(", ")}` : "בעלים ומנהלי מערכת"}
                    </span>
                  ) : null
                }
              />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

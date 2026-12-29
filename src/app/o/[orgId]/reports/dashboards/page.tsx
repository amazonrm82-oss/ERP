import type { Metadata } from "next";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { LockedState } from "@/components/ui/locked-state";
import { PageHeader } from "@/components/ui/page-header";
import { ListCard } from "@/components/ui/table";
import { SHARE_ROLE_LABELS } from "@/features/report-builder/catalog";
import { NewDashboardForm } from "@/features/report-builder/components/forms";
import { customReportsPath, dashboardPath } from "@/features/report-builder/paths";
import { listDashboards, reportBuilderAccess } from "@/features/report-builder/queries";
import { isAdminRole } from "@/features/settings/permissions";
import { getOrgContext } from "@/features/shell/queries";

export const metadata: Metadata = { title: "דשבורדים" };

/** RPT-05: the dashboards the person reads; owners and admins make new ones. */
export default async function DashboardsPage({ params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const context = await getOrgContext(orgId);
  const access = await reportBuilderAccess(orgId);
  const back = { href: customReportsPath(orgId), label: "דוחות מותאמים" };
  if (!access.dashboards) {
    return (
      <>
        <PageHeader title="דשבורדים" back={back} />
        <LockedState title="דשבורדים אינם כלולים בחבילה הנוכחית" description="בעלי העסק רואים את החבילות ב&quot;הגדרות > חבילה ושימוש&quot;." />
      </>
    );
  }
  const canManage = isAdminRole(context.role) && context.canWrite;
  const dashboards = await listDashboards(orgId);
  return (
    <>
      <PageHeader title="דשבורדים" description="כמה דוחות שמורים במסך אחד, עם סינון משותף של תקופה, צוות ותהליך מכירה." back={back} />
      <div className="space-y-5">
        {dashboards.length === 0 ? (
          <EmptyState title="אין עדיין דשבורדים" description={canManage ? "צרו דשבורד והוסיפו אליו דוחות שמורים." : "כשבעלי העסק ישתפו איתכם דשבורד, הוא יופיע כאן."} />
        ) : (
          <ul className="grid gap-2">
            {dashboards.map((d) => (
              <li key={d.id}>
                <ListCard
                  href={dashboardPath(orgId, d.id)}
                  title={d.name}
                  subtitle={canManage ? (d.sharedRoles.length > 0 ? `משותף עם ${d.sharedRoles.map((r) => SHARE_ROLE_LABELS[r]).join(", ")}` : "בעלים ומנהלי מערכת") : undefined}
                />
              </li>
            ))}
          </ul>
        )}
        {canManage ? (
          <Card>
            <CardHeader title="דשבורד חדש" />
            <CardBody>
              <NewDashboardForm orgId={orgId} />
            </CardBody>
          </Card>
        ) : null}
      </div>
    </>
  );
}

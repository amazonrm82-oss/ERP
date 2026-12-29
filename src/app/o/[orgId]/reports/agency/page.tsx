import type { Metadata } from "next";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { PageHeader } from "@/components/ui/page-header";
import { adReportPeriodText } from "@/features/ad-report-links/components/ad-report-view";
import { AgencyReportsPanel } from "@/features/agency-reports/components/agency-reports-panel";
import { agencyReportMonths } from "@/features/agency-reports/public";
import { listAgencyReports } from "@/features/agency-reports/queries";
import { orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { formatDate, zoneDate } from "@/lib/format";
import { paths } from "@/lib/paths";

export const metadata: Metadata = { title: "דוח חודשי ללקוח" };

type Props = { params: Promise<{ orgId: string }> };

// CHN-02: the monthly reports to a client, for owners and admins (the database answers nothing to anyone else).
export default async function AgencyReportsPage({ params }: Props) {
  const { orgId } = await params;
  const context = await getOrgContext(orgId);
  const header = <PageHeader title="דוח חודשי ללקוח" back={{ href: paths.reports(orgId), label: "דוחות" }} />;
  const locked = (title: string, description?: string) => (
    <>
      {header}
      <Card>
        <EmptyState kind="locked" title={title} description={description} />
      </Card>
    </>
  );
  if (context.role !== "owner" && context.role !== "admin") {
    return locked("פנו לבעלים של העסק", "רק בעלים או מנהל מערכת מכינים ומאשרים דוח חודשי.");
  }
  // owner (1000) ב: the report's own key only; the numbers come from the business's own leads and deals
  if (!(await orgHasFeature(orgId, "agency_reports"))) {
    return locked("דוח חודשי ללקוח אינו כלול בחבילה הנוכחית.");
  }
  const rows = await listAgencyReports(orgId);
  const months = agencyReportMonths(zoneDate(new Date(), context.org.timeZone));
  return (
    <div className="space-y-5">
      {header}
      <Card aria-labelledby="agency-reports-title">
        <CardHeader id="agency-reports-title" title="דוחות" />
        <CardBody className="space-y-3">
          <p className="text-sm">
            דוח במיתוג העסק עם המספרים של חודש אחד: כמה לידים, כמה רלוונטיים, כמה עסקאות נסגרו ובכמה כסף, ומי שרשאי לראות עלויות
            רואה גם את ההחזר על הפרסום: הוצאות שנמשכו מחשבונות הפרסום (אם חוברו) ועלויות קמפיין שהוזנו ידנית. הטיוטה היא תמונה שמורה של המספרים; היא יוצאת רק אחרי שבעלים או מנהל מערכת בודקים ומאשרים
            אותה, ורק אז נוצר קישור. בלי שמות, טלפונים או פרטי לקוחות.
          </p>
          <AgencyReportsPanel
            orgId={orgId}
            months={months}
            rows={
              rows?.map((r) => ({
                ...r,
                periodText: adReportPeriodText(r),
                createdText: formatDate(r.createdAt),
                expiresText: r.expiresAt ? formatDate(r.expiresAt) : null,
              })) ?? null
            }
          />
        </CardBody>
      </Card>
    </div>
  );
}

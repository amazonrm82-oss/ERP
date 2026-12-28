import type { Metadata } from "next";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { adReportPeriodText } from "@/features/ad-report-links/components/ad-report-view";
import { AgencyReportsPanel } from "@/features/agency-reports/components/agency-reports-panel";
import { agencyReportMonths } from "@/features/agency-reports/public";
import { listAgencyReports } from "@/features/agency-reports/queries";
import { orgHasFeature } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { formatDate, zoneDate } from "@/lib/format";

export const metadata: Metadata = { title: "דוח חודשי ללקוח" };

type Props = { params: Promise<{ orgId: string }> };

// CHN-02: the monthly reports to a client, for owners and admins (the database answers nothing to anyone else).
export default async function AgencyReportsPage({ params }: Props) {
  const { orgId } = await params;
  const context = await getOrgContext(orgId);
  if (context.role !== "owner" && context.role !== "admin") {
    return <p className="text-md text-ink-soft">רק בעלים או מנהל מערכת מכינים ומאשרים דוח חודשי.</p>;
  }
  // owner (1000) ב: the report's own key only; the numbers come from the business's own leads and deals
  if (!(await orgHasFeature(orgId, "agency_reports"))) {
    return <p className="text-md text-ink-soft">דוח חודשי ללקוח אינו כלול בחבילה הנוכחית.</p>;
  }
  const rows = await listAgencyReports(orgId);
  const months = agencyReportMonths(zoneDate(new Date(), context.org.timeZone));
  return (
    <div className="space-y-5">
      <h1 className="text-xl font-semibold">דוח חודשי ללקוח</h1>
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

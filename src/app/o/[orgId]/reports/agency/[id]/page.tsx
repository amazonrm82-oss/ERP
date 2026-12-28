import type { Metadata } from "next";
import Link from "next/link";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { AgencyReportApprove } from "@/features/agency-reports/components/agency-report-approve";
import { AgencyReportView } from "@/features/agency-reports/components/agency-report-view";
import { agencyReportsPath, monthText } from "@/features/agency-reports/public";
import { getAgencyReportPreview } from "@/features/agency-reports/queries";
import { getOrgContext } from "@/features/shell/queries";

export const metadata: Metadata = { title: "דוח חודשי ללקוח" };

type Props = { params: Promise<{ orgId: string; id: string }> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// CHN-02: one monthly report as the client will see it; a draft is approved here.
export default async function AgencyReportPage({ params }: Props) {
  const { orgId, id } = await params;
  const context = await getOrgContext(orgId);
  const back = (
    <Link href={agencyReportsPath(orgId)} className="text-sm underline-offset-2 hover:underline">
      חזרה לדוחות החודשיים
    </Link>
  );
  const preview = UUID.test(id) ? await getAgencyReportPreview(orgId, id) : ({ ok: false, reason: "not-found" } as const);
  if (!preview.ok) {
    const text = preview.reason === "costs" ? "בדוח הזה יש עלויות פרסום, ורק מי שרשאי לראות עלויות רואה אותו." : preview.reason === "error" ? "לא הצלחנו לטעון את הדוח." : "הדוח לא נמצא.";
    return (
      <div className="space-y-3">
        {back}
        <p className="text-md text-ink-soft">{text}</p>
      </div>
    );
  }
  const report = preview.report;
  const draft = report.status === "draft";
  return (
    <div className="space-y-5">
      {back}
      <h1 className="text-xl font-semibold">דוח חודשי: {monthText(report.month)}</h1>
      {draft ? (
        <Card aria-labelledby="agency-approve-title">
          <CardHeader id="agency-approve-title" title="טיוטה, מחכה לאישור" />
          <CardBody>{context.canWrite ? <AgencyReportApprove orgId={orgId} reportId={id} /> : <p className="text-sm text-ink-soft">העסק במצב קריאה בלבד.</p>}</CardBody>
        </Card>
      ) : null}
      <AgencyReportView report={report} showExpiry={!draft} />
    </div>
  );
}

import type { Metadata } from "next";

import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/feedback";
import { PageHeader } from "@/components/ui/page-header";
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
  const back = { href: agencyReportsPath(orgId), label: "חזרה לדוחות החודשיים" };
  const preview = UUID.test(id) ? await getAgencyReportPreview(orgId, id) : ({ ok: false, reason: "not-found" } as const);
  if (!preview.ok) {
    const text = preview.reason === "costs" ? "בדוח הזה יש עלויות פרסום, ורק מי שרשאי לראות עלויות רואה אותו." : preview.reason === "error" ? "לא הצלחנו לטעון את הדוח." : "הדוח לא נמצא.";
    return (
      <>
        <PageHeader title="דוח חודשי" back={back} />
        {preview.reason === "error" ? (
          <p role="alert" className="rounded-md bg-danger-soft px-3 py-2.5 text-sm text-danger">
            {text}
          </p>
        ) : (
          <Card>
            <EmptyState kind={preview.reason === "costs" ? "locked" : "search"} title={text} />
          </Card>
        )}
      </>
    );
  }
  const report = preview.report;
  const draft = report.status === "draft";
  return (
    <div className="space-y-5">
      <PageHeader title={`דוח חודשי: ${monthText(report.month)}`} back={back} />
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

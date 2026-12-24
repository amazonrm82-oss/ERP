import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { ButtonLink, buttonClasses } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { EmptyState, FormError } from "@/components/ui/feedback";
import { PageHeader } from "@/components/ui/page-header";
import { deleteCustomReportAction } from "@/features/report-builder/actions";
import { SHARE_ROLE_LABELS } from "@/features/report-builder/catalog";
import { ReportView } from "@/features/report-builder/components/report-view";
import { computedNotes } from "@/features/report-builder/export";
import {
  customReportExportPath,
  customReportsPath,
  reportBuilderPath,
} from "@/features/report-builder/paths";
import { getMyPermissions } from "@/features/permissions/queries";
import { canExport } from "@/features/reports/request";
import {
  builderFields,
  getCustomReport,
  reportBuilderAccess,
  runReport,
} from "@/features/report-builder/queries";
import { isAdminRole } from "@/features/settings/permissions";
import { orgPdfQuotaZero } from "@/features/settings/queries";
import { PDF_FROM_PERSONAL } from "@/features/plans/pdf-quota";
import { getOrgContext } from "@/features/shell/queries";
import { isUuid } from "@/lib/paths";

export const metadata: Metadata = { title: "דוח מותאם" };

/** RPT-04 / RPT-06: a saved report, run with the viewer's own rights. */
export default async function CustomReportPage({
  params,
}: {
  params: Promise<{ orgId: string; reportId: string }>;
}) {
  const { orgId, reportId } = await params;
  if (!isUuid(reportId)) notFound();
  const context = await getOrgContext(orgId);
  const access = await reportBuilderAccess(orgId);
  const back = { href: customReportsPath(orgId), label: "דוחות מותאמים" };
  const report = await getCustomReport(orgId, reportId);
  if (!report) notFound();
  if (!access.customReports) {
    return (
      <>
        <PageHeader title={report.name} back={back} />
        <EmptyState
          kind="locked"
          title="בונה הדוחות אינו כלול בחבילה הנוכחית"
          description="הדוח נשמר, ויחזור לפעול כשהיכולת תהיה בחבילה."
        />
      </>
    );
  }
  const canManage = isAdminRole(context.role) && context.canWrite;
  // RPT-04 completion: the file of the report, for whoever may export reports (the database judges again)
  const exportable = canExport(context.role, await getMyPermissions(orgId));
  // owner (337) א: no PDF in a plan whose PDF quota is zero ("זמין מחבילת אישית"); the export route still refuses
  const pdfZero = exportable ? await orgPdfQuotaZero(orgId) : false;
  const spec = report.spec;
  const [fields, result] = spec
    ? await Promise.all([
        builderFields(orgId, spec.object),
        runReport(orgId, spec),
      ])
    : [[], null];

  return (
    <>
      <PageHeader
        title={report.name}
        description={
          canManage
            ? report.sharedRoles.length > 0
              ? `משותף עם ${report.sharedRoles.map((r) => SHARE_ROLE_LABELS[r]).join(", ")}. כל צופה רואה רק את הרשומות שמותר לו לראות.`
              : "רק בעלים ומנהלי מערכת רואים את הדוח."
            : "הדוח מציג רק את הרשומות שמותר לכם לראות."
        }
        back={back}
        actions={
          canManage || exportable ? (
            <span className="flex flex-wrap gap-2">
              {exportable && spec ? (
                <>
                  <a
                    href={customReportExportPath(orgId, report.id, "xlsx")}
                    className={buttonClasses("secondary", "sm")}
                    download
                  >
                    ייצוא ל-Excel
                  </a>
                  <a
                    href={customReportExportPath(orgId, report.id, "csv")}
                    className={buttonClasses("secondary", "sm")}
                    download
                  >
                    ייצוא ל-CSV
                  </a>
                  {/* (855) ב: the summary as a PDF, counted in the monthly PDF quota; no download attribute, so a
                      refusal shows as a readable page */}
                  {pdfZero ? (
                    <span className="inline-flex items-center gap-2 text-sm text-ink-soft">
                      <span
                        className={buttonClasses("secondary", "sm")}
                        aria-disabled="true"
                      >
                        ייצוא ל-PDF
                      </span>
                      {PDF_FROM_PERSONAL}
                    </span>
                  ) : (
                    <a
                      href={customReportExportPath(orgId, report.id, "pdf")}
                      className={buttonClasses("secondary", "sm")}
                    >
                      ייצוא ל-PDF
                    </a>
                  )}
                </>
              ) : null}
              {canManage ? (
                <>
                  <ButtonLink
                    href={reportBuilderPath(orgId, { id: report.id })}
                    variant="secondary"
                    size="sm"
                  >
                    עריכה
                  </ButtonLink>
                  <ConfirmButton
                    title={`למחוק את הדוח "${report.name}"?`}
                    description="הדוח יוסר גם מכל דשבורד שהוא מופיע בו."
                    confirmLabel="מחיקה"
                    action={deleteCustomReportAction.bind(
                      null,
                      orgId,
                      report.id,
                    )}
                  >
                    מחיקה
                  </ConfirmButton>
                </>
              ) : null}
            </span>
          ) : null
        }
      />
      <Card>
        <CardBody>
          {!spec || !result ? (
            <FormError message="הגדרות הדוח לא תקינות. ערכו את הדוח ושמרו אותו שוב." />
          ) : !result.ok ? (
            <FormError message={result.message} />
          ) : result.value.allowed ? (
            <ReportView
              answer={result.value}
              fields={fields}
              title={report.name}
              extraNotes={computedNotes(spec, fields)}
            />
          ) : (
            <p className="text-md text-ink-soft">
              אין לכם גישה לדוחות של העסק הזה.
            </p>
          )}
        </CardBody>
      </Card>
    </>
  );
}

import { renderPdf } from "@/features/pdf/render";
import { getMyPermissions } from "@/features/permissions/queries";
import { customReportRowCount, customReportSections } from "@/features/report-builder/export";
import {
  appliedFilterName,
  customReportCsvZip,
  customReportFilterLines,
  customReportPeriodText,
  customReportWorkbook,
  RECORDS_TOO_MANY,
  recordsOverCap,
} from "@/features/report-builder/export-file";
import { builderFields, getCustomReport, pipelineOptions, reportBuilderAccess, runReport, teamOptions } from "@/features/report-builder/queries";
import { dashboardFiltersFrom } from "@/features/report-builder/spec";
import { customReportRecordIds, customReportRecordsTable } from "@/features/report-builder/records-server";
import { reportMadeAt, reportPdfDocument } from "@/features/reports/pdf";
import { canExport } from "@/features/reports/request";
import { listMembers } from "@/features/settings/queries";
import { getOrgContext } from "@/features/shell/queries";
import { isUuid } from "@/lib/paths";
import { createClient } from "@/lib/supabase/server";

const text = (status: number, body: string) =>
  new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

const FAILED = "לא הצלחנו להכין את הקובץ. נסו שוב.";

// RPT-02's refusals of a PDF (the month's quota, too many this minute), the same words as the built-in reports
const PDF_REFUSED: Record<string, string> = {
  "limit:max_pdf_per_month": "הגעתם למכסת קובצי ה-PDF החודשית, ולכן הדוח לא הופק כ-PDF. אפשר לייצא אותו ל-Excel או ל-CSV.",
  "rate:pdf": "הופקו הרבה קובצי PDF בדקה האחרונה. נסו שוב בעוד דקה.",
};

// RPT-04 export, owner (853) ב and (855) ב: a saved builder report, run with the user's own session (RLS decides what is
// counted and which records are listed, as on screen). Excel (?format=xlsx) = two sheets, "סיכום" and "רשומות"; CSV (the
// default) = a ZIP of summary.csv and records.csv; PDF (?format=pdf) = the summary table only, counted in max_pdf_per_month.
// Logged in the audit log (custom_report_file_log) before a byte is handed over: no entry, no file.
export async function GET(request: Request, { params }: { params: Promise<{ orgId: string; reportId: string }> }) {
  const { orgId, reportId } = await params;
  if (!isUuid(reportId)) return new Response("not found", { status: 404 });
  const context = await getOrgContext(orgId);
  const report = await getCustomReport(orgId, reportId);
  if (!report) return new Response("not found", { status: 404 });
  if (!(await reportBuilderAccess(orgId)).customReports) return new Response("not found", { status: 404 });
  if (!canExport(context.role, await getMyPermissions(orgId))) {
    return text(403, "ייצוא מותר לבעלים, למנהלי מערכת, למנהלי צוות ולמי שקיבל הרשאת ייצוא.");
  }
  if (!report.spec) return text(500, "הגדרות הדוח לא תקינות. ערכו את הדוח ושמרו אותו שוב.");
  const searchParams = new URL(request.url).searchParams;
  const formatParam = searchParams.get("format");
  // owner (861) א: a dashboard card's file carries the dashboard's filters, checked as the dashboard checks them
  const filters = dashboardFiltersFrom({
    from: searchParams.get("from") ?? undefined,
    to: searchParams.get("to") ?? undefined,
    team: searchParams.get("team") ?? undefined,
    pipeline: searchParams.get("pipeline") ?? undefined,
  });
  const format = formatParam === "xlsx" ? "xlsx" : formatParam === "pdf" ? "pdf" : "csv";
  const supabase = await createClient();

  if (format === "pdf") {
    // a cheap read-only look at the month's quota and the minute's rate first, so a refused export is not rendered for nothing
    const precheck = await supabase.rpc("pdf_quota_check", { p_org: orgId });
    if (precheck.error) return text(precheck.error.code === "42501" ? 403 : 500, FAILED);
    const refusedEarly = typeof precheck.data === "string" ? PDF_REFUSED[precheck.data] : undefined;
    if (refusedEarly) return text(429, refusedEarly);
  }

  const [fields, result] = await Promise.all([builderFields(orgId, report.spec.object), runReport(orgId, report.spec, filters)]);
  if (!result.ok) return text(500, result.message);
  if (!result.value.allowed) return new Response("not found", { status: 404 });
  const answer = result.value;
  const sections = customReportSections(answer, fields, report.name);
  const day = new Date().toISOString().slice(0, 10);

  if (format === "pdf") {
    // owner (860) א: the summary table only, with the report's name, the period, the filter in words and "הודפס ב-"
    const [teams, pipelines, members] = await Promise.all([
      answer.team_applied && filters.team_id ? teamOptions(orgId) : Promise.resolve([]),
      answer.pipeline_applied && filters.pipeline_id ? pipelineOptions(orgId) : Promise.resolve([]),
      listMembers(orgId),
    ]);
    // a team or sales process that applied but whose name this viewer cannot read is still said to apply
    const teamName = appliedFilterName(answer.team_applied, filters.team_id, teams);
    const pipelineName = appliedFilterName(answer.pipeline_applied, filters.pipeline_id, pipelines);
    const bytes = await renderPdf(
      reportPdfDocument({
        title: report.name,
        business: context.org.name,
        periodText: customReportPeriodText(answer.period, filters),
        filters: customReportFilterLines(report.spec.filter, fields, {
          team: teamName,
          pipeline: pipelineName,
          members: members.map((m) => ({ value: m.userId, label: m.name })),
        }),
        madeAt: reportMadeAt(new Date(), context.org.timeZone, "הודפס"),
        view: { kpis: [], sections },
      }),
    );
    // rendered before it is logged, so a failed render counts nothing; logged (one production) before a byte goes out
    const logged = await supabase.rpc("custom_report_file_log", {
      p_org: orgId,
      p_report: report.id,
      p_rows: customReportRowCount(answer),
      p_format: "pdf",
    });
    if (logged.error) {
      const refused = logged.error.hint ? PDF_REFUSED[logged.error.hint] : undefined;
      return text(refused ? 429 : logged.error.code === "42501" ? 403 : 500, refused ?? FAILED);
    }
    return new Response(bytes as unknown as BodyInit, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Length": String(bytes.length),
        "Content-Disposition": `attachment; filename="custom-report-${day}.pdf"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  // the records behind the report (owner (853) ב): at most 10,000, else no file and a request to narrow the report
  const recordIds = await customReportRecordIds(orgId, report.spec, filters);
  if (!recordIds.ok) return text(500, recordIds.message);
  if (!recordIds.value.allowed) return new Response("not found", { status: 404 });
  if (recordsOverCap(recordIds.value)) return text(413, RECORDS_TOO_MANY);
  const records = await customReportRecordsTable(orgId, recordIds.value, fields);

  const { error } = await supabase.rpc("custom_report_file_log", {
    p_org: orgId,
    p_report: report.id,
    p_rows: customReportRowCount(answer),
    p_format: format,
    p_records: records.body.length,
  });
  if (error) return text(error.code === "42501" ? 403 : 500, FAILED);

  if (format === "xlsx") {
    return new Response(customReportWorkbook(report.name, sections, records) as unknown as BodyInit, {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="custom-report-${day}.xlsx"`,
        "Cache-Control": "no-store",
      },
    });
  }
  return new Response(customReportCsvZip(report.name, sections, records) as unknown as BodyInit, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="custom-report-${day}.zip"`,
      "Cache-Control": "no-store",
    },
  });
}

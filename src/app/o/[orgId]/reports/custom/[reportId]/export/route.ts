import { getMyPermissions } from "@/features/permissions/queries";
import { customReportRowCount, customReportSections } from "@/features/report-builder/export";
import { builderFields, getCustomReport, reportBuilderAccess, runReport } from "@/features/report-builder/queries";
import { csvCell } from "@/features/reports/format";
import { canExport } from "@/features/reports/request";
import { reportXlsxRows } from "@/features/reports/xlsx";
import { getOrgContext } from "@/features/shell/queries";
import { isUuid } from "@/lib/paths";
import { createClient } from "@/lib/supabase/server";
import { sheetName, xlsxSheet } from "@/lib/xlsx";

const text = (status: number, body: string) =>
  new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

// RPT-04 completion: a saved builder report as CSV, or as Excel with ?format=xlsx, run with the user's own session (RLS
// decides what is counted, as on screen), logged in the audit log before a byte is handed over (no entry, no file).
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
  const xlsx = new URL(request.url).searchParams.get("format") === "xlsx";

  const [fields, result] = await Promise.all([builderFields(orgId, report.spec.object), runReport(orgId, report.spec)]);
  if (!result.ok) return text(500, result.message);
  if (!result.value.allowed) return new Response("not found", { status: 404 });
  const answer = result.value;
  const sections = customReportSections(answer, fields, report.name);

  const supabase = await createClient();
  const { error } = await supabase.rpc("custom_report_export_log", {
    p_org: orgId,
    p_report: report.id,
    p_rows: customReportRowCount(answer),
    p_format: xlsx ? "xlsx" : "csv",
  });
  if (error) return text(error.code === "42501" ? 403 : 500, "לא הצלחנו להכין את הקובץ. נסו שוב.");

  const day = new Date().toISOString().slice(0, 10);
  if (xlsx) {
    const file = xlsxSheet(sheetName(report.name, "דוח"), reportXlsxRows(report.name, null, { kpis: [], sections }));
    return new Response(file as unknown as BodyInit, {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="custom-report-${day}.xlsx"`,
        "Cache-Control": "no-store",
      },
    });
  }

  const lines: string[] = [csvCell("text", report.name)];
  for (const section of sections) {
    lines.push(section.columns.map((c) => csvCell("text", c.kind === "money" ? `${c.label} (₪)` : c.label)).join(","));
    for (const row of section.rows) {
      lines.push(section.columns.map((c) => csvCell(c.kind, row[c.key])).join(","));
    }
    if (section.note) lines.push("", csvCell("text", section.note));
  }
  // BOM: Excel opens UTF-8 Hebrew correctly only with it
  const body = `\uFEFF${lines.join("\r\n")}\r\n`;
  return new Response(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="custom-report-${day}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}

import { monthStart, shiftMonth, statementRows } from "@/features/commissions/model";
import { currentMonth, getCommissionStatement } from "@/features/commissions/queries";
import { getOrgContext } from "@/features/shell/queries";
import { orgHasFeature } from "@/features/settings/queries";
import { csvText } from "@/lib/csv";
import { DbReadError } from "@/lib/db-read";
import { isUuid } from "@/lib/paths";
import { createClient } from "@/lib/supabase/server";
import { xlsxFile } from "@/lib/xlsx";

const text = (status: number, body: string) =>
  new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

// CMS-04: one person's monthly statement as CSV, or as Excel with ?format=xlsx, with the user's session: the statement says
// only what the screen says (no profit or rate of a profit plan without cost rights), and the export is logged first.
export async function GET(request: Request, { params }: { params: Promise<{ orgId: string; userId: string }> }) {
  const { orgId, userId } = await params;
  if (!isUuid(orgId) || !isUuid(userId)) return text(404, "not found");
  const context = await getOrgContext(orgId);
  if (!(await orgHasFeature(orgId, "commissions"))) return text(404, "not found");
  const searchParams = new URL(request.url).searchParams;
  const month = monthStart(searchParams.get("month")) ?? shiftMonth(currentMonth(context.org.timeZone), -1);
  const xlsx = searchParams.get("format") === "xlsx";
  let statement;
  try {
    statement = await getCommissionStatement(orgId, userId, month);
  } catch (error) {
    if (error instanceof DbReadError && error.code === "42501") return text(404, "not found");
    throw error;
  }
  const rows = statementRows(statement);
  // logged before the file is handed over; no log, no file (a member exports only their own statement)
  const supabase = await createClient();
  const { error } = await supabase.rpc("commission_statement_export_log", {
    p_org: orgId,
    p_user: userId,
    p_month: month,
    p_rows: rows.length - 1,
    p_format: xlsx ? "xlsx" : "csv",
  });
  if (error?.code === "42501") return text(403, "ייצוא מותר לבעלים, למנהלי מערכת, למנהלי צוות, למי שקיבל הרשאת ייצוא, ולנציג לדף שלו.");
  if (error) return text(500, "לא הצלחנו להכין את הקובץ. נסו שוב.");
  const fileName = `commissions-${month.slice(0, 7)}`;
  if (xlsx) {
    const file = xlsxFile("עמלות", rows[0], rows.slice(1));
    return new Response(file as unknown as BodyInit, {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${fileName}.xlsx"`,
        "Cache-Control": "no-store",
      },
    });
  }
  // BOM: Excel opens UTF-8 Hebrew correctly only with it
  const body = "\ufeff" + rows.map((row) => row.map((cell) => csvText(cell)).join(",")).join("\r\n") + "\r\n";
  return new Response(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${fileName}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}

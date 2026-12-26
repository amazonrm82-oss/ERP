import "server-only";

import { DOCUMENT_EXPORT_HEADER, documentExportRows } from "@/features/documents/export-table";
import { documentListFilters } from "@/features/documents/list";
import { listDocuments, type DocumentListItem } from "@/features/documents/queries";
import { PAYMENT_EXPORT_HEADER, paymentExportRows } from "@/features/payments/export-table";
import { paymentListFilters } from "@/features/payments/list";
import { listPayments, type PaymentListItem } from "@/features/payments/queries";
import { getMyPermissions } from "@/features/permissions/queries";
import { canExport } from "@/features/reports/request";
import { orgHasFeature } from "@/features/settings/queries";
import { getOrgContext, getUserNames } from "@/features/shell/queries";
import { readAllPages } from "@/lib/paged-read";
import { createClient } from "@/lib/supabase/server";
import { xlsxWorkbook, type XlsxSheetInput } from "@/lib/xlsx";

import { getExpensesAccess } from "./access";
import { parseMonth } from "./month";
import { EXPENSE_SHEET_HEADER, expenseSheetRows, headerRow, monthLastDay } from "./month-export";
import { listMonthExpenses } from "./queries";

// EXP-03 (owner (903) ג): the accountant's file of one month: the documents (by document date), the payments (by payment
// date) and the expenses (by expense date) in one Excel workbook, one sheet each. Read with the user's session, so RLS
// decides every row, as every list export (LST-08). Whoever may export (app.can_export) AND sees costs (the file carries
// expenses), while the plan holds `expenses` and the module is on; the documents and payments sheets only while their own
// keys hold. Written to the audit log first (log_list_export 'accountant_month'): no entry, no file.

const MAX_ROWS = 50_000;
const FORBIDDEN = "את הקובץ לרואה החשבון מורידים בעלים, מנהלי מערכת, ומנהלים או חברי צוות שמותר להם לייצא ולראות עלויות.";
const NOT_ON = "מודול ההוצאות לא פעיל בעסק הזה.";
const text = (message: string, status: number) => new Response(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });

export async function exportAccountantMonth(request: Request, orgId: string): Promise<Response> {
  const context = await getOrgContext(orgId);
  const [access, granted] = await Promise.all([getExpensesAccess(orgId), getMyPermissions(orgId)]);
  if (!access.on) return text(NOT_ON, 404);
  if (!access.seesCosts || !canExport(context.role, granted)) return text(FORBIDDEN, 403);
  const month = parseMonth(new URL(request.url).searchParams.get("month"));
  if (!month) return text("בחרו חודש.", 400);
  const from = `${month}-01`;
  const to = monthLastDay(month);
  const [hasDocuments, hasPayments] = await Promise.all([orgHasFeature(orgId, "documents"), orgHasFeature(orgId, "payments")]);

  const documents = hasDocuments
    ? await readAllPages<DocumentListItem>(
        async (start, end) =>
          (await listDocuments(orgId, { ...documentListFilters({ from, to }), pay: null, page: 1, chunk: { from: start, size: end - start + 1 } })).documents,
        { limit: MAX_ROWS },
      )
    : { rows: [], complete: true };
  const payments = hasPayments
    ? await readAllPages<PaymentListItem>(
        async (start, end) => (await listPayments(orgId, { ...paymentListFilters({ from, to }), page: 1, chunk: { from: start, size: end - start + 1 } })).payments,
        { limit: MAX_ROWS },
      )
    : { rows: [], complete: true };
  const expenses = await listMonthExpenses(orgId, month);
  if (!documents.complete || !payments.complete || !expenses.complete) {
    return text("בחודש הזה יותר שורות ממה שאפשר לייצא בבת אחת. פנו לתמיכה.", 413);
  }

  // the audit entry comes first: no entry, no file
  const supabase = await createClient();
  const sheets: Record<string, number> = { expenses: expenses.expenses.length };
  if (hasDocuments) sheets.documents = documents.rows.length;
  if (hasPayments) sheets.payments = payments.rows.length;
  const { error } = await supabase.rpc("log_list_export", {
    p_org: orgId,
    p_object: "accountant_month",
    p_format: "xlsx",
    p_rows: documents.rows.length + payments.rows.length + expenses.expenses.length,
    p_scope: "filtered",
    p_filters: { month, sheets },
  });
  if (error) return text(error.code === "42501" ? FORBIDDEN : error.hint === "feature:expenses" ? NOT_ON : "לא הצלחנו להכין את הקובץ. נסו שוב.", error.code === "42501" ? 403 : 500);

  const names = await getUserNames([...documents.rows.map((d) => d.createdBy), ...payments.rows.map((p) => p.createdBy)]);
  const workbook: XlsxSheetInput[] = [];
  if (hasDocuments) {
    workbook.push({
      name: "מסמכים",
      rows: [headerRow(DOCUMENT_EXPORT_HEADER), ...documentExportRows(documents.rows, names, context.org.timeZone)],
      freezeFirstRow: true,
    });
  }
  if (hasPayments) {
    workbook.push({ name: "תשלומים", rows: [headerRow(PAYMENT_EXPORT_HEADER), ...paymentExportRows(payments.rows, names, context.org.timeZone)], freezeFirstRow: true });
  }
  workbook.push({ name: "הוצאות", rows: [headerRow(EXPENSE_SHEET_HEADER), ...expenseSheetRows(expenses.expenses)], freezeFirstRow: true });
  return new Response(xlsxWorkbook(workbook) as unknown as BodyInit, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="accountant-${month}.xlsx"`,
      "Cache-Control": "no-store",
    },
  });
}

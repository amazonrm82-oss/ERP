import "server-only";

import { lineNote, lineTitle, parseLedger } from "@/features/balances/ledger";
import { sessionCheck } from "@/lib/auth";
import { csvText } from "@/lib/csv";
import { zoneDate } from "@/lib/format";
import { isUuid } from "@/lib/paths";
import { xlsxFile } from "@/lib/xlsx";

import {
  ACCOUNTANT_REASON_TEXT,
  accountantPeriod,
  amountCell,
  DOCUMENT_EXPORT_HEADER,
  documentExportRow,
  exportCutShort,
  ledgerRefusal,
  PAYMENT_EXPORT_HEADER,
  paymentExportRow,
} from "./model";
import { getAccountantDocuments, getAccountantLedger, getAccountantPayments } from "./queries";

// CHN-03: the accountant's export, through the same definers with p_export = true (each logs one accountant_export entry in
// the business's audit log). At most 5,000 documents or payments; a ledger as BAL-01 gives it (500 lines).

const EXPORT_LIMIT = 5000;
const LEDGER_HEADER = ["תאריך", "פירוט", "הערה", "חובה", "זכות", "יתרה"];

const text = (message: string, status: number) =>
  new Response(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

function fileResponse(name: string, sheet: string, header: string[], rows: string[][], format: "csv" | "xlsx"): Response {
  const filename = `${name}-${zoneDate(new Date())}.${format}`;
  if (format === "xlsx") {
    return new Response(xlsxFile(sheet, header, rows) as unknown as BodyInit, {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  }
  const lines = [header, ...rows].map((values) => values.map((value) => csvText(value)).join(","));
  // BOM: Excel opens UTF-8 Hebrew correctly only with it
  return new Response(`\uFEFF${lines.join("\r\n")}\r\n`, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "no-store" },
  });
}

export async function exportAccountantList(request: Request, orgId: string): Promise<Response> {
  if (!isUuid(orgId)) return text("לא נמצא.", 404);
  const session = await sessionCheck();
  if (!session.ok) return text(session.message, 401);
  const url = new URL(request.url);
  const kind = url.searchParams.get("kind");
  const format = url.searchParams.get("format") === "xlsx" ? "xlsx" : "csv";
  const period = accountantPeriod(zoneDate(new Date()), url.searchParams.get("from"), url.searchParams.get("to"));

  if (kind === "documents") {
    const answer = await getAccountantDocuments(orgId, period, { limit: EXPORT_LIMIT, exported: true });
    if (!answer.allowed) return text(ACCOUNTANT_REASON_TEXT[answer.reason], 403);
    const cut = exportCutShort(answer);
    if (cut) return text(cut, 422);
    return fileResponse("documents", "מסמכים", DOCUMENT_EXPORT_HEADER, answer.documents.map(documentExportRow), format);
  }
  if (kind === "payments") {
    const answer = await getAccountantPayments(orgId, period, { limit: EXPORT_LIMIT, exported: true });
    if (!answer.allowed) return text(ACCOUNTANT_REASON_TEXT[answer.reason], 403);
    const cut = exportCutShort(answer);
    if (cut) return text(cut, 422);
    return fileResponse("payments", "תשלומים", PAYMENT_EXPORT_HEADER, answer.payments.map(paymentExportRow), format);
  }
  if (kind === "ledger") {
    const [customerKind, customerId] = (url.searchParams.get("customer") ?? "").split(":");
    if ((customerKind !== "company" && customerKind !== "contact") || !isUuid(customerId)) return text("בחרו לקוח.", 400);
    const raw = await getAccountantLedger(orgId, { kind: customerKind, id: customerId }, period, true);
    const refusal = ledgerRefusal(raw);
    if (refusal) return text("reason" in refusal ? ACCOUNTANT_REASON_TEXT[refusal.reason] : "הלקוח לא נמצא.", "reason" in refusal ? 403 : 404);
    const ledger = parseLedger(raw);
    if (!ledger.allowed || ledger.partial) return text("לא הצלחנו להכין את הקובץ.", 500);
    const cut = exportCutShort(ledger);
    if (cut) return text(cut, 422);
    const rows = ledger.lines.map((line) => [line.date, lineTitle(line), lineNote(line) ?? "", amountCell(line.debit), amountCell(line.credit), amountCell(line.balance)]);
    return fileResponse("ledger", "כרטסת", LEDGER_HEADER, rows, format);
  }
  return text("סוג ייצוא לא מוכר.", 400);
}

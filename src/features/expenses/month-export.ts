import type { XlsxCell } from "@/lib/xlsx";

import { expenseNet } from "./month";
import type { Expense } from "./queries";

// EXP-03: the expenses sheet of the accountant's monthly file (pure, unit-tested). Money cells are in shekels.

export const EXPENSE_SHEET_HEADER = ["תאריך", "ספק", "קטגוריה", "מספר מסמך", "תיאור", "עסקה", "סכום ששולם", 'מע"מ', 'לפני מע"מ', "קבלות"] as const;

const money = (agorot: number): XlsxCell => ({ type: "money", value: agorot / 100 });

export function expenseSheetRows(expenses: Expense[]): XlsxCell[][] {
  return expenses.map((expense) => [
    { type: "date", value: expense.spentOn },
    expense.supplierLabel ?? "",
    expense.categoryName ?? "",
    expense.reference ?? "",
    expense.description ?? "",
    expense.dealName ?? "",
    money(expense.amountAgorot),
    money(expense.vatAgorot),
    money(expenseNet(expense.amountAgorot, expense.vatAgorot, true)),
    { type: "number", value: expense.receipts.filter((r) => !r.waiting).length },
  ]);
}

/** The sheet's header as bold text cells. */
export function headerRow(header: readonly string[]): XlsxCell[] {
  return header.map((value) => ({ type: "text" as const, value, bold: true }));
}

/** The last day of a month ("2026-02" -> "2026-02-28"). */
export function monthLastDay(month: string): string {
  const [year, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(year, m, 0)).getUTCDate();
  return `${month}-${String(last).padStart(2, "0")}`;
}

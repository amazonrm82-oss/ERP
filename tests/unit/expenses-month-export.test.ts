import { describe, expect, it } from "vitest";

import { EXPENSE_SHEET_HEADER, expenseSheetRows, headerRow, monthLastDay } from "@/features/expenses/month-export";
import type { Expense } from "@/features/expenses/queries";

const expense: Expense = {
  id: "e1",
  spentOn: "2026-11-03",
  categoryId: "c1",
  categoryName: "שיווק ופרסום",
  supplierKind: "name",
  supplierCompanyId: null,
  supplierContactId: null,
  supplierLabel: "דפוס כהן",
  amountAgorot: 11800,
  vatAgorot: 1800,
  description: "עלונים",
  reference: "4512",
  dealId: null,
  dealName: null,
  projectId: null,
  projectName: null,
  receipts: [
    { id: "f1", name: "a.pdf", mimeType: "application/pdf", sizeBytes: 10, waiting: false },
    { id: "f2", name: "b.pdf", mimeType: "application/pdf", sizeBytes: 10, waiting: true },
  ],
  createdBy: null,
};

describe("the accountant's monthly file (EXP-03)", () => {
  it("one expense row: date, names, money in shekels and the confirmed receipts", () => {
    const [row] = expenseSheetRows([expense]);
    expect(row).toHaveLength(EXPENSE_SHEET_HEADER.length);
    expect(row[0]).toEqual({ type: "date", value: "2026-11-03" });
    expect(row.slice(1, 6)).toEqual(["דפוס כהן", "שיווק ופרסום", "4512", "עלונים", ""]);
    expect(row.slice(6)).toEqual([{ type: "money", value: 118 }, { type: "money", value: 18 }, { type: "money", value: 100 }, { type: "number", value: 1 }]);
  });

  it("the header is bold text and the month's last day is right", () => {
    expect(headerRow(["א"])).toEqual([{ type: "text", value: "א", bold: true }]);
    expect(monthLastDay("2026-02")).toBe("2026-02-28");
    expect(monthLastDay("2028-02")).toBe("2028-02-29");
    expect(monthLastDay("2026-12")).toBe("2026-12-31");
  });
});

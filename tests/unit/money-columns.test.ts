import { describe, expect, it } from "vitest";

import { creditCell, debtCell, parseMoneyColumns } from "@/features/balances/money-columns";

describe("PAY-03 / BAL-02 recorder money columns", () => {
  it("reads rows, partial rows and a closed answer", () => {
    const rows = parseMoneyColumns({
      allowed: true,
      rows: [
        { id: "a", partial: false, debt: 4200, overdue_debt: 3000, credit: "1500" },
        { id: "b", partial: true, debt: null, overdue_debt: null, credit: null },
        { id: "c", partial: false, debt: null, overdue_debt: null, credit: 0 },
      ],
    });
    expect(creditCell(rows.get("a"))).toBe(1500);
    expect(debtCell(rows.get("a"))).toEqual({ open: 4200, overdue: 3000 });
    expect(creditCell(rows.get("b"))).toBe("partial");
    expect(debtCell(rows.get("b"))).toBe("partial");
    // no balances key: no debt figure, the credit still shows
    expect(debtCell(rows.get("c"))).toBeUndefined();
    expect(creditCell(rows.get("c"))).toBe(0);
    // a row not read at all
    expect(creditCell(rows.get("x"))).toBeUndefined();
    expect(parseMoneyColumns({ allowed: false }).size).toBe(0);
  });

  it("refuses an unknown shape", () => {
    expect(() => parseMoneyColumns({ allowed: true })).toThrow();
    expect(() => parseMoneyColumns({ allowed: true, rows: [{ id: "a", partial: false, debt: -1, overdue_debt: 0, credit: 0 }] })).toThrow();
  });
});

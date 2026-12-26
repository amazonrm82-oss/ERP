import { describe, expect, it } from "vitest";

import { parseMetaCostReview, quarterLabel } from "@/features/platform/meta-cost";

describe("backlog 24: the quarterly Meta cost reminder", () => {
  it("reads the database's answer and refuses any other shape", () => {
    expect(parseMetaCostReview({ quarter: "2027-01-01", checked: false, checked_at: null })).toEqual({ quarter: "2027-01-01", checked: false, checked_at: null });
    for (const bad of [null, {}, { quarter: "2027-02-01", checked: false, checked_at: null }, { quarter: "2027-01-01", checked: "no", checked_at: null }]) {
      expect(() => parseMetaCostReview(bad), JSON.stringify(bad)).toThrow();
    }
  });

  it("names each quarter by its months", () => {
    expect(quarterLabel("2027-01-01")).toBe("ינואר עד מרץ 2027");
    expect(quarterLabel("2027-04-01")).toBe("אפריל עד יוני 2027");
    expect(quarterLabel("2027-07-01")).toBe("יולי עד ספטמבר 2027");
    expect(quarterLabel("2026-10-01")).toBe("אוקטובר עד דצמבר 2026");
  });
});

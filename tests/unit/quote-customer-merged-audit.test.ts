import { describe, expect, it } from "vitest";

import { auditEntryNote } from "@/features/audit/condition-removal";
import { ACTION_LABELS } from "@/features/audit/labels";
import { DEFAULT_TERMS } from "@/features/terminology/terms";

// owner (1132) ב: the quote's audit log says its customer was replaced by a merge (ids only, never shown)
describe("quote customer replaced by a merge", () => {
  const ids = { from: "00000000-0000-4000-8000-000000000001", to: "00000000-0000-4000-8000-000000000002" };

  it("has a label and a note with no id in it", () => {
    expect(ACTION_LABELS.customer_merged).toBe("הלקוח של ההצעה הוחלף במיזוג");
    const contact = auditEntryNote("customer_merged", { kind: "contact", ...ids }, DEFAULT_TERMS);
    expect(contact).toBe("איש הקשר של ההצעה הוחלף במיזוג רשומות כפולות; הפטור מאישור עבר לרשומה שנשארה");
    const company = auditEntryNote("customer_merged", { kind: "company", ...ids });
    expect(company).toBe("החברה של ההצעה הוחלפה במיזוג רשומות כפולות; הפטור מאישור עבר לרשומה שנשארה");
    for (const note of [contact, company]) {
      expect(note).not.toContain(ids.from);
      expect(note).not.toContain(ids.to);
    }
    expect(auditEntryNote("customer_merged", {})).toBe("הלקוח של ההצעה הוחלף במיזוג רשומות כפולות");
  });
});

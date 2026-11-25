import { describe, expect, it } from "vitest";

import { IMPORT_TARGETS } from "@/features/imports/fields";
import {
  importPunchCard,
  mapsPunchCards,
  PUNCH_CALL_USED_MAX,
  PUNCH_FAILED,
  punchCallSlices,
  PUNCH_KEYS,
  PUNCH_NO_PRODUCT,
  PUNCH_NO_REMAINING,
  punchCardsUndoneText,
  punchMappingComplete,
  punchResultWarning,
  punchRowCount,
  punchRowsText,
} from "@/features/imports/punch-card";
import { importedUsesText } from "@/features/punch-cards/balance";

// GAP-12 (owner's answer (2) ג): a punch card balance in a contacts import.
describe("import: punch card balances (GAP-12)", () => {
  it("is offered on contacts only, and needs the product and the remaining entries", () => {
    expect(IMPORT_TARGETS.contact.filter((t) => PUNCH_KEYS.has(t.key)).map((t) => t.key)).toEqual(["punch_card", "punch_remaining", "punch_total", "punch_expires_on"]);
    for (const entity of ["lead", "company", "deal", "task", "product"] as const) expect(IMPORT_TARGETS[entity].some((t) => PUNCH_KEYS.has(t.key))).toBe(false);
    expect(mapsPunchCards(["", "punch_total"])).toBe(true);
    expect(mapsPunchCards(["phone"])).toBe(false);
    expect(punchMappingComplete(["punch_card", "punch_total"])).toBe(false);
    expect(punchMappingComplete(["punch_remaining", "x", "punch_card"])).toBe(true);
  });

  it("reads a row's card and never guesses a number or a date", () => {
    expect(importPunchCard("", "", "", "")).toEqual({ card: null, warning: null });
    expect(importPunchCard(" PIL-10 ", "4", "", "")).toEqual({ card: { product: "PIL-10", remaining: 4, total: null, expiresOn: null }, warning: null });
    expect(importPunchCard("פילאטיס", "7", "12", "31/12/2027")).toEqual({
      card: { product: "פילאטיס", remaining: 7, total: 12, expiresOn: "2027-12-31" },
      warning: null,
    });
    expect(importPunchCard("", "4", "", "").warning).toBe(PUNCH_NO_PRODUCT);
    expect(importPunchCard("פילאטיס", "", "", "").warning).toBe(PUNCH_NO_REMAINING);
    for (const bad of ["0", "שתיים", "2.5", "-1", "1001"]) {
      expect(importPunchCard("פילאטיס", bad, "", "")).toMatchObject({ card: null });
      expect(importPunchCard("פילאטיס", bad, "", "").warning).toContain(bad);
    }
    // a total under the remaining entries, or over 1,000
    expect(importPunchCard("פילאטיס", "5", "4", "").card).toBeNull();
    expect(importPunchCard("פילאטיס", "5", "1001", "").card).toBeNull();
    expect(importPunchCard("פילאטיס", "5", "", "מחר").card).toBeNull();
    expect(importPunchCard("פילאטיס", "5", "", "מחר").warning).toContain("מחר");
  });

  it("splits a chunk's cards so each call stays under 1,000 cards and 20,000 known used entries", () => {
    const w = (remaining: number, total: number | null) => ({ card: { product: "P", remaining, total, expiresOn: null } });
    // 21 cards using 999 each: 20 in the first call, 1 in the second
    expect(punchCallSlices(Array.from({ length: 21 }, () => w(1, 1000))).map((s) => s.length)).toEqual([20, 1]);
    // no total known: only the item cap applies (the database's refusal splits further)
    expect(punchCallSlices(Array.from({ length: 2500 }, () => w(3, null))).map((s) => s.length)).toEqual([1000, 1000, 500]);
    expect(punchCallSlices([])).toEqual([]);
    for (const slice of punchCallSlices(Array.from({ length: 300 }, (_, i) => w(1, (i % 7) * 100 + 1)))) {
      expect(slice.reduce((sum, x) => sum + (x.card.total ?? 0) - x.card.remaining, 0)).toBeLessThanOrEqual(PUNCH_CALL_USED_MAX);
    }
    expect(importedUsesText(1)).toBe("כניסה אחת נוצלה לפני הייבוא");
    expect(importedUsesText(6)).toBe("6 כניסות נוצלו לפני הייבוא");
  });

  it("names the database's answers and the undo", () => {
    expect(punchResultWarning("written", "x")).toBeNull();
    for (const r of ["exists", "product", "product_ambiguous", "entries", "date", "refused", "invalid"] as const) {
      expect(punchResultWarning(r, "PIL-10")).toMatch(/לא נפתחה|לא נפתחה עוד אחת/);
    }
    expect(punchResultWarning("product", "PIL-10")).toContain("PIL-10");
    expect(punchResultWarning(undefined, "x")).toBe(PUNCH_FAILED);
    expect(punchCardsUndoneText(0, 0)).toBe("");
    expect(punchCardsUndoneText(1, 0)).toBe(" גם הכרטיסייה שנפתחה בו בוטלה.");
    expect(punchCardsUndoneText(3, 1)).toBe(" גם 3 הכרטיסיות שנפתחו בו בוטלו. כרטיסייה אחת שנפתחה בו נשארה פעילה.");
    expect(punchRowCount([["דנה", "PIL"], ["רון", " "], ["גל", "PIL"]], ["first_name", "punch_card"])).toBe(2);
    expect(punchRowCount([["דנה"]], ["first_name"])).toBe(0);
    expect(punchRowsText(1)).toBe("שורה אחת בקובץ תפתח כרטיסייה.");
  });
});

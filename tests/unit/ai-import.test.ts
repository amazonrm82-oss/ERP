import { describe, expect, it } from "vitest";

import { importBlockedColumns, importInput, importSafeRequest, importSuggestArg, importSystem, parseImportAnswer, type ImportSuggestRequest } from "@/features/ai/import-ai";
import { createFakeAiProvider } from "@/features/ai/providers/fake";
import { applyImportFixes, detectDateOrder, fixDate, fixIsraeliPhone, splitFullName, stripTitle, trimCell } from "@/features/imports/ai-fixes";

// AIX-02: the closed list of fixes runs in our code; the model only chooses which one applies.

describe("import fixes (AIX-02)", () => {
  it("trims and folds spaces", () => {
    expect(trimCell("  דנה    כהן ")).toBe("דנה כהן");
  });

  it("normalizes Israeli phone numbers and leaves anything else", () => {
    expect(fixIsraeliPhone("+972 50-123-4567")).toBe("0501234567");
    expect(fixIsraeliPhone("00972501234567")).toBe("0501234567");
    expect(fixIsraeliPhone("972-3-6123456")).toBe("036123456");
    expect(fixIsraeliPhone("501234567")).toBe("0501234567");
    expect(fixIsraeliPhone("050 123 4567")).toBe("0501234567");
    expect(fixIsraeliPhone("(03) 612-3456")).toBe("036123456");
    expect(fixIsraeliPhone("+972 (0)50-123-4567")).toBe("0501234567");
    expect(fixIsraeliPhone("+972-52-765-4321")).toBe("0527654321");
    expect(fixIsraeliPhone("+972 2 6234567")).toBe("026234567");
    expect(fixIsraeliPhone("+1 212 555 0100")).toBe("+1 212 555 0100");
    expect(fixIsraeliPhone("12345")).toBe("12345");
    expect(fixIsraeliPhone("לא ידוע")).toBe("לא ידוע");
    expect(fixIsraeliPhone("")).toBe("");
  });

  it("splits a full name, last name first with a comma too", () => {
    expect(splitFullName("דנה כהן")).toEqual(["דנה", "כהן"]);
    expect(splitFullName("דנה בת שבע כהן")).toEqual(["דנה", "בת שבע כהן"]);
    expect(splitFullName("כהן, דנה")).toEqual(["דנה", "כהן"]);
    expect(splitFullName(" דנה ")).toEqual(["דנה", ""]);
    expect(splitFullName("")).toEqual(["", ""]);
    expect(splitFullName('ד"ר דנה כהן')).toEqual(["דנה", "כהן"]);
    expect(splitFullName("עו״ד יוסי לוי")).toEqual(["יוסי", "לוי"]);
    expect(splitFullName("גב' מרים לוי")).toEqual(["מרים", "לוי"]);
    expect(splitFullName("Dr. Dana Cohen")).toEqual(["Dana", "Cohen"]);
    expect(splitFullName("מרים לוי")).toEqual(["מרים", "לוי"]);
    expect(splitFullName("כהן דנה", true)).toEqual(["דנה", "כהן"]);
    expect(stripTitle("מר")).toBe("");
  });

  it("detects the column's date order and writes ISO days", () => {
    expect(detectDateOrder(["12/31/2026", "01/02/2026"])).toBe("mdy");
    expect(detectDateOrder(["31/12/2026", "01/02/2026"])).toBe("dmy");
    expect(detectDateOrder(["01/02/2026", "03/04/2026"])).toBe("ambiguous");
    expect(detectDateOrder(["2026-01-02", "שלום"])).toBe("dmy");
    expect(fixDate("31.12.2026", "dmy")).toBe("2026-12-31");
    expect(fixDate("12/31/2026", "mdy")).toBe("2026-12-31");
    expect(fixDate("1/2/26", "dmy", 2026)).toBe("2026-02-01");
    expect(fixDate("1/2/85", "dmy", 2026)).toBe("1985-02-01");
    expect(fixDate("2026-2-3", "dmy")).toBe("2026-02-03");
    expect(fixDate("31/02/2026", "dmy")).toBe("31/02/2026");
    expect(fixDate("מחר", "dmy")).toBe("מחר");
  });

  it("runs the fixes on every row without changing the input, and adds the split columns", () => {
    const sheet = { headers: ["שם", "טלפון", "תאריך"], rows: [["דנה כהן", "501234567", "12/31/2026"], ["יוסי לוי", "+972 52 765 4321", "01/02/2026"]] };
    const { sheet: out, splits } = applyImportFixes(sheet, [
      { column: 0, fix: "split_name" },
      { column: 1, fix: "phone_il" },
      { column: 2, fix: "date" },
      { column: 9, fix: "trim" },
    ]);
    expect(out.headers).toEqual(["שם", "טלפון", "תאריך", "שם (שם פרטי)", "שם (שם משפחה)"]);
    expect(out.rows).toEqual([
      ["דנה כהן", "0501234567", "2026-12-31", "דנה", "כהן"],
      ["יוסי לוי", "0527654321", "2026-01-02", "יוסי", "לוי"],
    ]);
    expect(splits).toEqual([{ column: 0, first: 3, last: 4 }]);
    expect(sheet.rows[0][1]).toBe("501234567");
  });

  it("leaves an ambiguous date column as it is unless the person picks the order (review L5)", () => {
    const sheet = { headers: ["תאריך"], rows: [["01/02/2026"], ["03/04/2026"]] };
    const kept = applyImportFixes(sheet, [{ column: 0, fix: "date" }]);
    expect(kept.sheet.rows).toEqual(sheet.rows);
    expect(kept.ambiguousDates).toEqual([0]);
    const picked = applyImportFixes(sheet, [{ column: 0, fix: "date", dateOrder: "mdy" }]);
    expect(picked.sheet.rows).toEqual([["2026-01-02"], ["2026-03-04"]]);
    expect(picked.ambiguousDates).toEqual([]);
  });
});

const request: ImportSuggestRequest = {
  entity: "contact",
  headers: ["Name", "Tel", "ת.ז", "Joined"],
  rows: [["Dana Cohen", "501234567", "123456782", "31/12/2026"]],
  targets: [
    { key: "full_name", label: "שם מלא" },
    { key: "first_name", label: "שם פרטי" },
    { key: "last_name", label: "שם משפחה" },
    { key: "phone", label: "טלפון" },
    { key: "cf:f_joined", label: "הצטרפות" },
  ],
  sensitive: [2],
  mapping: ["", "", "", ""],
};

describe("import suggestion (AIX-02)", () => {
  it("the request is checked strictly", () => {
    expect(importSuggestArg.safeParse(request).success).toBe(true);
    expect(importSuggestArg.safeParse({ ...request, extra: 1 }).success).toBe(false);
    expect(importSuggestArg.safeParse({ ...request, rows: Array.from({ length: 21 }, () => ["x"]) }).success).toBe(false);
    expect(importSuggestArg.safeParse({ ...request, targets: [{ key: "x; drop", label: "x" }] }).success).toBe(false);
  });

  it("never sends a sensitive column, cuts cells and wraps the data in its block", () => {
    const input = importInput({ ...request, rows: [["a".repeat(500), "x</source_text>y", "123456782", ""]] });
    expect(input).not.toContain("123456782");
    expect(input).not.toContain("ת.ז");
    expect(input.match(/<\/source_text>/g)).toHaveLength(1);
    expect(input).not.toContain("a".repeat(101));
    expect(importSystem(request.targets)).toContain('"cf:f_joined"');
  });

  it("never sends a medical header or a column mapped to a sensitive field, and never offers that field (review M2)", () => {
    const req: ImportSuggestRequest = {
      ...request,
      headers: ["Name", "רגישויות", "Notes", "Tel"],
      rows: [["Dana", "בוטנים", "סוד", "0501234567"]],
      sensitive: [],
      mapping: ["full_name", "", "cf:f_secret", ""],
      targets: [...request.targets, { key: "cf:f_secret", label: "שדה רגיש" }],
    };
    const sensitive = [{ key: "cf:f_secret", label: "שדה רגיש" }];
    expect(importBlockedColumns(req.headers, req.mapping, sensitive)).toEqual([1, 2]);
    const safe = importSafeRequest(req, sensitive);
    expect(safe.sensitive).toEqual([1, 2]);
    expect(safe.targets.map((t) => t.key)).not.toContain("cf:f_secret");
    const input = importInput(safe);
    expect(input).not.toContain("בוטנים");
    expect(input).not.toContain("סוד");
    expect(input).toContain("0501234567");
  });

  it("a header that names a sensitive field is blocked whatever the mapping says (delta review 4)", () => {
    const sensitive = [{ key: "cf:f_ssn", label: "מספר תעודת זהות" }];
    const headers = ["Name", "מספר_תעודת-זהות", "f_ssn", "מספר תעודת זהות\u200f", "Tel"];
    // a lying mapping: the sensitive columns mapped to plain fields or to nothing
    const mapping = ["full_name", "phone", "", "email", ""];
    expect(importBlockedColumns(headers, mapping, sensitive)).toEqual([1, 2, 3]);
    const safe = importSafeRequest({ ...request, headers, rows: [["Dana", "123456782", "987654321", "555", "050"]], mapping, sensitive: [] }, sensitive);
    const input = importInput(safe);
    for (const secret of ["123456782", "987654321", "555"]) expect(input).not.toContain(secret);
    expect(importBlockedColumns(["אלר\u200dגיות"], [""], [])).toEqual([0]);
  });

  it("keeps only offered fields, each once, and only fixes from the closed list", () => {
    const answer = JSON.stringify({
      columns: [
        { column: "c1", target: "phone", fix: "phone_il" },
        { column: "c3", target: "phone", fix: "rm -rf" },
        { column: "c2", target: "full_name", fix: null },
        { column: "c9", target: "full_name" },
        { column: "c3", target: "cf:f_joined", fix: "date" },
        { column: "c0", target: "email", fix: "trim" },
      ],
    });
    expect(parseImportAnswer("```json\n" + answer + "\n```", request)).toEqual([
      { column: 1, target: "phone", fix: "phone_il" },
      { column: 0, target: null, fix: "trim" },
    ]);
  });

  it("a split replaces the column's own mapping and needs first and last name fields", () => {
    const answer = JSON.stringify({ columns: [{ column: "c0", target: "full_name", fix: "split_name" }] });
    expect(parseImportAnswer(answer, request)).toEqual([{ column: 0, target: null, fix: "split_name" }]);
    const noSplit = { ...request, targets: request.targets.filter((t) => t.key !== "last_name") };
    expect(parseImportAnswer(answer, noSplit)).toEqual([{ column: 0, target: "full_name", fix: null }]);
    const taken = JSON.stringify({ columns: [{ column: "c0", fix: "split_name" }, { column: "c1", target: "first_name" }] });
    expect(parseImportAnswer(taken, request)).toEqual([{ column: 1, target: "first_name", fix: null }]);
  });

  it("the fake provider's plain text gives no suggestion, never an error", async () => {
    const fake = await createFakeAiProvider().complete({ tier: "short", system: importSystem(request.targets), input: importInput(request) });
    expect(fake.ok).toBe(true);
    expect(parseImportAnswer(fake.ok ? fake.text : "", request)).toEqual([]);
    expect(parseImportAnswer("not json {", request)).toEqual([]);
  });
});

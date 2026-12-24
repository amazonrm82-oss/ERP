import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";

import {
  customReportCsvZip,
  customReportWorkbook,
  RECORDS_SHEET,
  RECORDS_SHEET_MAX,
  RECORDS_TOO_MANY,
  recordsCsvLines,
  recordsOverCap,
  SUMMARY_SHEET,
  summaryCsvLines,
  customReportFilterLines,
  customReportPeriodText,
  withGroupColumns,
  appliedFilterName,
} from "@/features/report-builder/export-file";
import { customReportExportPath } from "@/features/report-builder/paths";
import { dashboardFiltersFrom } from "@/features/report-builder/spec";
import { reportMadeAt } from "@/features/reports/pdf";
import type { ReportSection } from "@/features/reports/definitions";
import { xlsxSheet, xlsxWorkbook } from "@/lib/xlsx";

// RPT-04 export, owner (853) ב: a builder report's file holds the summary and the records behind it.

const parts = (file: Uint8Array) => Object.fromEntries(Object.entries(unzipSync(file)).map(([path, bytes]) => [path, strFromU8(bytes)]));

const sections: ReportSection[] = [
  {
    title: "לידים לפי סטטוס",
    columns: [
      { key: "g1", label: "סטטוס", kind: "text" },
      { key: "value", label: "סכום", kind: "money" },
    ],
    rows: [
      { g1: "חדש", value: 12550 },
      { g1: 'סה"כ', value: 12550 },
    ],
    empty: "אין רשומות",
  },
];
const records = { header: ["שם", "טלפון"], body: [["דנה", "=1+1"], ["יוסי", ""]] };

describe("the records sheet of a builder report", () => {
  it("CSV is a ZIP of summary.csv and records.csv, each with a BOM; every records cell goes through csvCell", () => {
    const zip = customReportCsvZip("לידים", sections, records);
    const files = parts(zip);
    const raw = unzipSync(zip);
    // the BOM (EF BB BF): Excel opens UTF-8 Hebrew correctly only with it (TextDecoder hides it, so the bytes are read)
    const bom = (bytes: Uint8Array) => bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
    expect(Object.keys(files).sort()).toEqual(["records.csv", "summary.csv"]);
    expect(bom(raw["summary.csv"])).toBe(true);
    expect(files["summary.csv"]).toContain('"סכום (₪)"');
    expect(files["summary.csv"]).toContain("125.5");
    expect(bom(raw["records.csv"])).toBe(true);
    // a formula is defused, as in every other export
    expect(files["records.csv"]).not.toContain('"=1+1"');
    expect(recordsCsvLines(records)[0]).toBe('"שם","טלפון"');
    expect(recordsCsvLines(records)).toHaveLength(3);
    expect(summaryCsvLines("לידים", sections)[0]).toBe('"לידים"');
  });

  it("Excel is one workbook with the sheets סיכום and רשומות, records with a bold frozen header", () => {
    const files = parts(customReportWorkbook("לידים", sections, records));
    expect(files["xl/workbook.xml"]).toContain(`<sheet name="${SUMMARY_SHEET}" sheetId="1" r:id="rId1"/>`);
    expect(files["xl/workbook.xml"]).toContain(`<sheet name="${RECORDS_SHEET}" sheetId="2" r:id="rId2"/>`);
    expect(files["xl/_rels/workbook.xml.rels"]).toContain('Id="rId3"');
    expect(files["[Content_Types].xml"]).toContain("/xl/worksheets/sheet2.xml");
    expect(files["xl/worksheets/sheet1.xml"]).toContain("לידים לפי סטטוס");
    expect(files["xl/worksheets/sheet2.xml"]).toContain('state="frozen"');
    expect(files["xl/worksheets/sheet2.xml"]).toContain("דנה");
    expect(files["xl/worksheets/sheet2.xml"]).toContain('s="1"');
  });

  it("past 10,000 records no file is made", () => {
    expect(RECORDS_SHEET_MAX).toBe(10000);
    expect(recordsOverCap({ ids: new Array(10000).fill("x"), more: false })).toBe(false);
    expect(recordsOverCap({ ids: new Array(10000).fill("x"), more: true })).toBe(true);
    expect(recordsOverCap({ ids: new Array(10001).fill("x"), more: false })).toBe(true);
    expect(RECORDS_TOO_MANY).toContain("10,000");
  });
});

describe("a workbook of several sheets", () => {
  it("keeps sheet names unique and valid", () => {
    const files = parts(xlsxWorkbook([{ name: "דוח", rows: [["א"]] }, { name: "דוח", rows: [["ב"]] }, { name: "a/b", rows: [] }]));
    expect(files["xl/workbook.xml"]).toContain('name="דוח" sheetId="1"');
    expect(files["xl/workbook.xml"]).toContain('name="דוח 2" sheetId="2"');
    expect(files["xl/workbook.xml"]).toContain('name="a b" sheetId="3"');
  });

  it("a single sheet is still the one-sheet file", () => {
    const files = parts(xlsxSheet("דוח", [["א"]]));
    expect(Object.keys(files).filter((p) => p.startsWith("xl/worksheets/"))).toEqual(["xl/worksheets/sheet1.xml"]);
    expect(files["xl/workbook.xml"]).toContain('<sheets><sheet name="דוח" sheetId="1" r:id="rId1"/></sheets>');
  });

  it("refuses an empty workbook", () => {
    expect(() => xlsxWorkbook([])).toThrow();
  });
});

describe("(859) א: the report's group fields as further columns", () => {
  const table = { header: ["שם", "טלפון", "סטטוס"], body: [["דנה", "050"], ["יוסי", "052"]], rowIds: ["a", "b"] };
  const items = [
    { id: "a", k1: "חורף", l1: null, k2: "2026-12-01", l2: null },
    { id: "b", k1: null, l1: null, k2: "2026-11-01", l2: null },
  ];
  const fields = [
    { key: "status", label: "סטטוס" },
    { key: "campaign", label: "קמפיין" },
    { key: "converted_at", label: "תאריך המרה" },
  ];

  it("adds a group field that is not among the default columns, with the summary's labels", () => {
    const out = withGroupColumns(
      table,
      { object: "lead", groups: [{ key: "campaign", kind: "text", bucket: null }, { key: "converted_at:month", kind: "date", bucket: "month" }], items },
      fields,
      ["phone", "email", "status", "source", "owner", "last_contact", "created"],
    );
    expect(out.header).toEqual(["שם", "טלפון", "סטטוס", "קמפיין", "תאריך המרה"]);
    expect(out.body[0]).toEqual(["דנה", "050", "חורף", "דצמבר 2026"]);
    expect(out.body[1]).toEqual(["יוסי", "052", "ללא", "נובמבר 2026"]);
  });

  it("never adds a field the list already shows (task_type is the list's type)", () => {
    const same = withGroupColumns(table, { object: "lead", groups: [{ key: "status", kind: "select", bucket: null }], items }, fields, ["status"]);
    expect(same.header).toEqual(table.header);
    const task = withGroupColumns(table, { object: "task", groups: [{ key: "task_type", kind: "select", bucket: null }], items }, fields, ["type"]);
    expect(task.header).toEqual(table.header);
  });
});

describe("(860) א: the PDF's period and filter lines", () => {
  const fields = [
    { key: "status", label: "סטטוס", kind: "select", options: [{ value: "s1", label: "חדש" }] },
    { key: "owner", label: "נציג", kind: "user" },
    { key: "created", label: "נוצר", kind: "date" },
  ];

  it("writes the filter in words, groups in parentheses, and the dashboard's team and sales process", () => {
    const lines = customReportFilterLines(
      {
        match: "all",
        groups: [
          { match: "any", conditions: [{ field: "status", op: "is", value: "s1" }, { field: "owner", op: "is", value: "me" }] },
          { match: "all", conditions: [{ field: "created", op: "last_days", value: "30" }] },
        ],
      },
      fields,
      { team: "מכירות", pipeline: null },
    );
    expect(lines).toEqual(["סינון: (סטטוס הוא חדש או נציג הוא אני) וגם נוצר ב-30 הימים האחרונים", "צוות: מכירות"]);
    expect(customReportFilterLines(null, fields)).toEqual([]);
    expect(customReportFilterLines({ match: "all", groups: [{ match: "all", conditions: [{ field: "created", op: "before", value: "2026-12-01" }] }] }, fields)).toEqual([
      "סינון: נוצר לפני 1.12.2026",
    ]);
  });

  it("a person the field lists no name for is named from the members list, else (לא זמין)", () => {
    const people = [{ key: "cf:rep", label: "נציג מטפל", kind: "user" }];
    const tree = (value: string) => ({ match: "all" as const, groups: [{ match: "all" as const, conditions: [{ field: "cf:rep", op: "is", value }] }] });
    const members = [{ value: "11111111-1111-4111-8111-111111111111", label: "דנה" }];
    expect(customReportFilterLines(tree(members[0].value), people, { members })).toEqual(["סינון: נציג מטפל הוא דנה"]);
    expect(customReportFilterLines(tree("22222222-2222-4222-8222-222222222222"), people, { members })).toEqual(["סינון: נציג מטפל הוא (לא זמין)"]);
  });

  it("a team or sales process that applied but has no readable name says (לא זמין); one that did not apply says nothing", () => {
    const teams = [{ value: "t1", label: "מכירות" }];
    expect(appliedFilterName(true, "t1", teams)).toBe("מכירות");
    expect(appliedFilterName(true, "t2", teams)).toBe("(לא זמין)");
    expect(appliedFilterName(false, "t1", teams)).toBeNull();
    expect(appliedFilterName(true, undefined, teams)).toBeNull();
    expect(customReportFilterLines(null, [], { team: "(לא זמין)", pipeline: "(לא זמין)" })).toEqual(["צוות: (לא זמין)", "תהליך מכירה: (לא זמין)"]);
  });

  it("the period is the range read, else the dashboard's dates, else all of it", () => {
    expect(customReportPeriodText({ from: "2026-11-01", to: "2026-11-30" }, {})).toBe("תקופה: 1.11.2026 עד 30.11.2026");
    expect(customReportPeriodText(null, { from: "2026-10-01", to: "2026-10-31" })).toBe("תקופה: 1.10.2026 עד 31.10.2026");
    expect(customReportPeriodText(undefined, {})).toBe("תקופה: כל התקופה");
  });

  it("the made-at line says הודפס ב- in the business zone", () => {
    expect(reportMadeAt(new Date("2026-12-24T10:05:00Z"), "Asia/Jerusalem", "הודפס")).toBe("הודפס ב-24.12.2026 12:05");
    expect(reportMadeAt(new Date("2026-12-24T10:05:00Z"), "Asia/Jerusalem")).toBe("הופק ב-24.12.2026 12:05");
  });
});

describe("(861) א: a dashboard card's file carries the dashboard's filters", () => {
  it("adds from, to, team and pipeline by the names the route reads, and nothing without them", () => {
    const org = "o";
    expect(customReportExportPath(org, "r", "csv")).toBe("/o/o/reports/custom/r/export");
    expect(customReportExportPath(org, "r", "pdf")).toBe("/o/o/reports/custom/r/export?format=pdf");
    const team = "11111111-1111-4111-8111-111111111111";
    const url = customReportExportPath(org, "r", "xlsx", { from: "2026-12-01", to: "2026-12-24", team_id: team });
    expect(url).toBe(`/o/o/reports/custom/r/export?format=xlsx&from=2026-12-01&to=2026-12-24&team=${team}`);
    const params = Object.fromEntries(new URL(url, "https://x").searchParams);
    expect(dashboardFiltersFrom(params)).toEqual({ from: "2026-12-01", to: "2026-12-24", team_id: team });
  });
});

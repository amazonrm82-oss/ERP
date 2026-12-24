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
} from "@/features/report-builder/export-file";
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

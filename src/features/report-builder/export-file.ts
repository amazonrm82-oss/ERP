import { strToU8, zipSync } from "fflate";

import type { ReportSection } from "@/features/reports/definitions";
import { csvCell } from "@/features/reports/format";
import { reportXlsxRows } from "@/features/reports/xlsx";
import { xlsxWorkbook } from "@/lib/xlsx";

// RPT-04 export (owner (853) ב): the files of a saved builder report. Pure (no database), so the unit test reads them; kept
// apart from export.ts, which the screen's client components import, so the ZIP and Excel code stay out of the browser.

/** At most this many records go into the "רשומות" sheet; past it no file is made. */
export const RECORDS_SHEET_MAX = 10000;

export const RECORDS_TOO_MANY = `בדוח יותר מ-${RECORDS_SHEET_MAX.toLocaleString("he-IL")} רשומות, ולכן לא הוכן קובץ. צמצמו את הדוח בסינון או בתקופה קצרה יותר ונסו שוב.`;

export const SUMMARY_SHEET = "סיכום";
export const RECORDS_SHEET = "רשומות";

/** The records sheet's table: a header row and text cells (the list export's cells). */
export type RecordsTable = { header: string[]; body: string[][] };

/** The summary as CSV lines: the title, then each section's header and rows (money in shekels), and its note. */
export function summaryCsvLines(title: string, sections: ReportSection[]): string[] {
  const lines: string[] = [csvCell("text", title)];
  for (const section of sections) {
    lines.push(section.columns.map((c) => csvCell("text", c.kind === "money" ? `${c.label} (₪)` : c.label)).join(","));
    for (const row of section.rows) {
      lines.push(section.columns.map((c) => csvCell(c.kind, row[c.key])).join(","));
    }
    if (section.note) lines.push("", csvCell("text", section.note));
  }
  return lines;
}

/** The records as CSV lines, every cell through csvCell (a formula is defused). */
export function recordsCsvLines(records: RecordsTable): string[] {
  return [records.header, ...records.body].map((values) => values.map((value) => csvCell("text", value)).join(","));
}

// BOM: Excel opens UTF-8 Hebrew correctly only with it
const csvFile = (lines: string[]) => `\uFEFF${lines.join("\r\n")}\r\n`;

/** CSV = two files in one ZIP: summary.csv (the table as shown) and records.csv (the records behind it). */
export function customReportCsvZip(title: string, sections: ReportSection[], records: RecordsTable): Uint8Array {
  return zipSync({
    "summary.csv": strToU8(csvFile(summaryCsvLines(title, sections))),
    "records.csv": strToU8(csvFile(recordsCsvLines(records))),
  });
}

/** Excel = one workbook, two sheets: "סיכום" (as the built-in reports' file) and "רשומות" (a bold, frozen header row). */
export function customReportWorkbook(title: string, sections: ReportSection[], records: RecordsTable): Uint8Array {
  return xlsxWorkbook([
    { name: SUMMARY_SHEET, rows: reportXlsxRows(title, null, { kpis: [], sections }) },
    {
      name: RECORDS_SHEET,
      rows: [records.header.map((value) => ({ type: "text" as const, value, bold: true })), ...records.body],
      freezeFirstRow: true,
    },
  ]);
}

/** Whether the records answer is too large for a file (more than RECORDS_SHEET_MAX). */
export function recordsOverCap(answer: { ids: string[]; more: boolean }): boolean {
  return answer.more || answer.ids.length > RECORDS_SHEET_MAX;
}

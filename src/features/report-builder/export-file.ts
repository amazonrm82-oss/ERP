import { strToU8, zipSync } from "fflate";

import { OP_LABELS } from "@/features/list-filters/model";
import type { ReportSection } from "@/features/reports/definitions";
import { csvCell } from "@/features/reports/format";
import { reportXlsxRows } from "@/features/reports/xlsx";
import { xlsxWorkbook } from "@/lib/xlsx";

import type { RbObject } from "./catalog";
import { groupLabel } from "./result";
import { splitGroupKey } from "./spec";

// RPT-04 export (owner (853) ב): the files of a saved builder report. Pure (no database), so the unit test reads them; kept
// apart from export.ts, which the screen's client components import, so the ZIP and Excel code stay out of the browser.

/** At most this many records go into the "רשומות" sheet; past it no file is made. */
export const RECORDS_SHEET_MAX = 10000;

export const RECORDS_TOO_MANY = `בדוח יותר מ-${RECORDS_SHEET_MAX.toLocaleString("he-IL")} רשומות, ולכן לא הוכן קובץ. צמצמו את הדוח בסינון או בתקופה קצרה יותר ונסו שוב.`;

export const SUMMARY_SHEET = "סיכום";
export const RECORDS_SHEET = "רשומות";

/** The records sheet's table: a header row and text cells (the list export's cells). */
export type RecordsTable = { header: string[]; body: string[][] };

/** A report's group as custom_report_records answers it, and one record's group keys and names. */
export type RecordGroup = { key: string; kind: string; bucket: string | null };
export type RecordItem = { id: string; k1: string | null; l1: string | null; k2: string | null; l2: string | null };
type GroupField = { key: string; label: string; options?: ReadonlyArray<{ value: string; label: string }> };

// a builder key whose list column has another name (the records sheet does not add it twice)
const LIST_COLUMN_OF: Partial<Record<RbObject, Record<string, string>>> = { task: { task_type: "type" } };

/**
 * Owner (859) א: the type's default list columns, plus each of the report's group fields that is not among them, as a column
 * holding the record's group label (the summary's own words: a status name, "ללא", a month for a date bucket). `table.rowIds`
 * names the record of each body row; a record with no item (never) gets empty cells.
 */
export function withGroupColumns(
  table: RecordsTable & { rowIds: string[] },
  answer: { object: RbObject; groups: RecordGroup[]; items: RecordItem[] },
  fields: GroupField[],
  shownKeys: string[],
): RecordsTable {
  const aliases = LIST_COLUMN_OF[answer.object] ?? {};
  const shown = new Set(shownKeys);
  const added = answer.groups
    .map((group, index) => ({ group, index, field: fields.find((f) => f.key === splitGroupKey(group.key).field) }))
    .filter(({ group }) => {
      const base = splitGroupKey(group.key).field;
      return !shown.has(aliases[base] ?? base);
    });
  if (added.length === 0) return { header: table.header, body: table.body };
  const byId = new Map(answer.items.map((item) => [item.id, item]));
  return {
    header: [...table.header, ...added.map(({ field }) => field?.label ?? "קבוצה")],
    body: table.body.map((cells, row) => {
      const item = byId.get(table.rowIds[row]);
      return [
        ...cells,
        ...added.map(({ group, index, field }) => {
          if (!item) return "";
          const [k, l] = index === 0 ? [item.k1, item.l1] : [item.k2, item.l2];
          return groupLabel(k, l, group, field?.options, group.kind);
        }),
      ];
    }),
  };
}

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

// ----------------------------------------------------------------------------
// The PDF's header lines (owner (860) א): the period and the filter, in words
// ----------------------------------------------------------------------------

type FilterField = { key: string; label: string; kind: string; options?: ReadonlyArray<{ value: string; label: string }> };
type FilterTreeShape = { match: "all" | "any"; groups: Array<{ match: "all" | "any"; conditions: Array<{ field: string; op: string; value?: string }> }> };

const dayText = (day: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  return m ? `${Number(m[3])}.${Number(m[2])}.${m[1]}` : day;
};

type Person = { value: string; label: string };

function conditionText(c: { field: string; op: string; value?: string }, fields: FilterField[], members: ReadonlyArray<Person>): string {
  const field = fields.find((f) => f.key === c.field);
  const label = field?.label ?? "שדה";
  const op = (OP_LABELS as Record<string, string>)[c.op] ?? c.op;
  if (["empty", "not_empty", "this_week", "this_month", "is_true", "is_false"].includes(c.op)) return `${label} ${op}`;
  const value = c.value ?? "";
  if (c.op === "last_days") return `${label} ב-${value} הימים האחרונים`;
  if (c.op === "older_than_days") return `${label} לפני יותר מ-${value} ימים`;
  if (c.op === "idle_days") return `${label} ${value} ימים או יותר`;
  if (c.op === "on_or_after" || c.op === "before") return `${label} ${op} ${dayText(value)}`;
  if (value === "me" && field?.kind === "user") return `${label} ${op} אני`;
  // a person by the business's members list (the viewer's own read), when the field carries no list of its own
  const option = field?.options?.find((o) => o.value === value) ?? (field?.kind === "user" ? members.find((m) => m.value === value) : undefined);
  if (option) return `${label} ${op} ${option.label}`;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-/.test(value)) return `${label} ${op} (לא זמין)`;
  return `${label} ${op} ${value}`;
}

/**
 * The report's filter as one readable line ("סינון: סטטוס הוא חדש וגם נציג הוא דנה"), and the dashboard's team and sales
 * process when they applied; nothing when there is no filter.
 */
export function customReportFilterLines(
  filter: FilterTreeShape | null | undefined,
  fields: FilterField[],
  extra: { team?: string | null; pipeline?: string | null; members?: ReadonlyArray<Person> } = {},
): string[] {
  const members = extra.members ?? [];
  const lines: string[] = [];
  if (filter && filter.groups.length > 0) {
    const join = (match: "all" | "any") => (match === "all" ? " וגם " : " או ");
    const groups = filter.groups.map((g) => {
      const text = g.conditions.map((c) => conditionText(c, fields, members)).join(join(g.match));
      return filter.groups.length > 1 && g.conditions.length > 1 ? `(${text})` : text;
    });
    lines.push(`סינון: ${groups.join(join(filter.match))}`);
  }
  if (extra.team) lines.push(`צוות: ${extra.team}`);
  if (extra.pipeline) lines.push(`תהליך מכירה: ${extra.pipeline}`);
  return lines;
}

/** The PDF's period line: the range the run read (a bounded object, a number view), else the dashboard's dates, else all. */
export function customReportPeriodText(period: { from: string; to: string } | null | undefined, filters: { from?: string; to?: string }): string {
  const range = period ?? (filters.from && filters.to ? { from: filters.from, to: filters.to } : null);
  return range ? `תקופה: ${dayText(range.from)} עד ${dayText(range.to)}` : "תקופה: כל התקופה";
}

/** The name of a dashboard team or sales process that applied to the report: its name, else "(לא זמין)"; null when it did not apply. */
export function appliedFilterName(applied: boolean | undefined, id: string | undefined, options: ReadonlyArray<{ value: string; label: string }>): string | null {
  if (!applied || !id) return null;
  return options.find((o) => o.value === id)?.label ?? "(לא זמין)";
}

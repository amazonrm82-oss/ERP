// AIX-02 "ייבוא חכם": the closed list of column fixes. The model only says WHICH fix suits a column; the fixes
// themselves are these pure functions, run by the wizard in the browser on every row of the file before the person
// checks the preview. A cell a fix cannot read is left exactly as it was (never guessed, never emptied).

export const IMPORT_FIXES = ["trim", "phone_il", "split_name", "date"] as const;
export type ImportFix = (typeof IMPORT_FIXES)[number];

export function isImportFix(value: unknown): value is ImportFix {
  return typeof value === "string" && (IMPORT_FIXES as readonly string[]).includes(value);
}

export const IMPORT_FIX_LABELS: Record<ImportFix, string> = {
  trim: "ניקוי רווחים",
  phone_il: "תיקון מספר טלפון ישראלי",
  split_name: "פיצול שם מלא לשם פרטי ושם משפחה",
  date: "תאריך בפורמט אחיד",
};

/** Spaces at both ends removed and runs of spaces (non-breaking ones too) folded into one. */
export function trimCell(value: string): string {
  return value.replace(/[\s ]+/g, " ").trim();
}

/**
 * An Israeli phone number in its local form, digits only ("0501234567", "036123456"): "+972 50-123-4567",
 * "00972501234567", "972501234567" and a mobile or landline whose leading 0 Excel dropped ("501234567") are read; any
 * other cell (a foreign number, text, too few or too many digits) is returned unchanged.
 */
export function fixIsraeliPhone(value: string): string {
  const raw = value.trim();
  if (raw === "" || /[^\d\s\-().+/]/.test(raw)) return value;
  let digits = raw.replace(/\D/g, "");
  if (raw.startsWith("+") && !digits.startsWith("972")) return value;
  if (digits.startsWith("00972")) digits = digits.slice(5);
  else if (digits.startsWith("972")) digits = digits.slice(3);
  // "+972 (0)50-..." and "0501234567": one leading 0 of the local form
  if (digits.startsWith("0")) digits = digits.slice(1);
  // national number: mobile 5X (9 digits), landline area 2,3,4,8,9 (8 digits), 7X numbers (9 digits)
  const ok = /^5\d{8}$/.test(digits) || /^[23489]\d{7}$/.test(digits) || /^7\d{8}$/.test(digits);
  return ok ? `0${digits}` : value;
}

// titles written before a name: dropped by the split (review L5), never kept as a first name
const TITLES = /^(?:ד["'״׳]?ר|דוקטור|פרופ['׳]?|פרופסור|עו["'״׳]?ד|רו["'״׳]?ח|מר|גב['׳]|גברת|הרב|dr|mr|mrs|ms|prof)\.?(?:\s+|$)/i;

/** The name without a leading title ("ד"ר", "עו"ד", "מר", "גב'", "Dr."), however many. */
export function stripTitle(value: string): string {
  let text = trimCell(value);
  for (let i = 0; i < 3; i += 1) {
    const next = text.replace(TITLES, "").trim();
    if (next === text) break;
    text = next;
  }
  return text;
}

/**
 * A full name split into first and last: "דנה כהן" -> ["דנה", "כהן"], "דנה בת שבע כהן" -> ["דנה", "בת שבע כהן"],
 * "כהן, דנה" (last name first, with a comma) -> ["דנה", "כהן"]; one word is a first name only. A leading title is dropped.
 * `lastFirst`: the column writes the last name first without a comma ("כהן דנה"), as the person said.
 */
export function splitFullName(value: string, lastFirst = false): [string, string] {
  const text = stripTitle(value);
  if (text === "") return ["", ""];
  const comma = text.indexOf(",");
  if (comma > 0 && text.indexOf(",", comma + 1) < 0) {
    const last = text.slice(0, comma).trim();
    const first = text.slice(comma + 1).trim();
    if (first && last) return [first, last];
  }
  const space = text.indexOf(" ");
  if (space < 0) return [text, ""];
  if (lastFirst) return [text.slice(space + 1), text.slice(0, space)];
  return [text.slice(0, space), text.slice(space + 1)];
}

export type DateOrder = "dmy" | "mdy";
const DATE_PARTS = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2}|\d{4})$/;
const ISO = /^(\d{4})-(\d{1,2})-(\d{1,2})$/;

/**
 * The order of a date column's day and month, read from its own cells: a first part above 12 = day first, a second
 * part above 12 = month first. Both seen = day first (as written in Israel). When no cell tells (every written date
 * could be either), "ambiguous": the column is left as it is unless the person picks the order (review L5).
 */
export function detectDateOrder(cells: readonly string[]): DateOrder | "ambiguous" {
  let dayFirst = false;
  let monthFirst = false;
  let seen = false;
  for (const cell of cells) {
    const m = DATE_PARTS.exec(cell.trim());
    if (!m) continue;
    seen = true;
    if (Number(m[1]) > 12) dayFirst = true;
    if (Number(m[2]) > 12) monthFirst = true;
  }
  if (monthFirst && !dayFirst) return "mdy";
  if (dayFirst) return "dmy";
  return seen ? "ambiguous" : "dmy";
}

const pad = (n: number) => String(n).padStart(2, "0");

function realDay(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1) return false;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return d <= last;
}

/**
 * A date cell in the column's order written as YYYY-MM-DD. A two-digit year is 20YY up to next year's two digits, else
 * 19YY. A cell that is not a real day (or already ISO) is returned unchanged (an ISO cell is only padded).
 */
export function fixDate(value: string, order: DateOrder, thisYear: number = new Date().getFullYear()): string {
  const text = value.trim();
  const iso = ISO.exec(text);
  if (iso) {
    const [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
    return realDay(y, m, d) ? `${y}-${pad(m)}-${pad(d)}` : value;
  }
  const parts = DATE_PARTS.exec(text);
  if (!parts) return value;
  const a = Number(parts[1]);
  const b = Number(parts[2]);
  let y = Number(parts[3]);
  if (parts[3].length === 2) y += y <= (thisYear + 1) % 100 ? 2000 : 1900;
  const [d, m] = order === "dmy" ? [a, b] : [b, a];
  return realDay(y, m, d) ? `${y}-${pad(m)}-${pad(d)}` : value;
}

export type SheetShape = { headers: string[]; rows: string[][] };
// lastFirst: a split of a column written last name first; dateOrder: the order the person picked for an ambiguous column
export type ColumnFix = { column: number; fix: ImportFix; lastFirst?: boolean; dateOrder?: DateOrder };

/**
 * Runs the chosen fixes on every row. A split adds two new columns at the end (first name, last name) and answers where
 * they are, so the wizard maps them; the original column stays in the file (the person decides whether to import it).
 * Pure: the sheet given is not changed.
 */
export function applyImportFixes(
  sheet: SheetShape,
  fixes: readonly ColumnFix[],
  thisYear?: number,
): { sheet: SheetShape; splits: Array<{ column: number; first: number; last: number }>; ambiguousDates: number[] } {
  const headers = [...sheet.headers];
  const rows = sheet.rows.map((row) => [...row]);
  const splits: Array<{ column: number; first: number; last: number }> = [];
  const ambiguousDates: number[] = [];
  const width = sheet.headers.length;
  for (const { column, fix, lastFirst, dateOrder } of fixes) {
    if (column < 0 || column >= width) continue;
    if (fix === "trim") for (const row of rows) row[column] = trimCell(row[column] ?? "");
    else if (fix === "phone_il") for (const row of rows) row[column] = fixIsraeliPhone(row[column] ?? "");
    else if (fix === "date") {
      const detected = detectDateOrder(rows.map((row) => row[column] ?? ""));
      const order = dateOrder ?? (detected === "ambiguous" ? null : detected);
      if (order === null) {
        ambiguousDates.push(column);
        continue;
      }
      for (const row of rows) row[column] = fixDate(row[column] ?? "", order, thisYear);
    } else if (fix === "split_name") {
      if (splits.some((s) => s.column === column)) continue;
      const first = headers.length;
      headers.push(`${sheet.headers[column]} (שם פרטי)`, `${sheet.headers[column]} (שם משפחה)`);
      for (const row of rows) row.push(...splitFullName(row[column] ?? "", lastFirst === true));
      splits.push({ column, first, last: first + 1 });
    }
  }
  return { sheet: { headers, rows }, splits, ambiguousDates };
}

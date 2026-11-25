// GAP-12 (owner's answer (2) ג, built with the punch cards in wave 3): a customer's punch card balance from the previous
// system, read from a contacts file. Owners and admins only, with the punch_cards key. Each row's card goes through
// public.import_punch_cards, which finds the product (by SKU, else by name), opens ONE active card on the row's contact
// the manual activation's way (no payment) and records the entries already used; an answer it cannot give is reported per
// row, never guessed. Pure (no database): used by the import (server.ts) and its unit tests.

import { parseDateCell } from "./record-cells";

export const PUNCH_ENTRIES_MAX = 1000;

/** The file's columns this adds to contacts (offered to owners and admins of a business with punch cards). */
export const PUNCH_TARGETS: Array<{ key: string; label: string; synonyms: string[] }> = [
  {
    key: "punch_card",
    label: 'כרטיסייה (שם המוצר או מק"ט)',
    synonyms: ["כרטיסייה", "כרטיסיה", "סוג כרטיסייה", "מנוי כניסות", "punch card", "card", "pass"],
  },
  { key: "punch_remaining", label: "כניסות שנותרו", synonyms: ["כניסות שנותרו", "יתרת כניסות", "נותרו", "remaining", "entries left"] },
  { key: "punch_total", label: 'סה"כ כניסות בכרטיסייה', synonyms: ['סה"כ כניסות', "סהכ כניסות", "מספר כניסות", "total entries"] },
  { key: "punch_expires_on", label: "תוקף הכרטיסייה עד", synonyms: ["תוקף עד", "תוקף", "בתוקף עד", "valid until", "expires", "expiry"] },
];

export const PUNCH_KEYS: ReadonlySet<string> = new Set(PUNCH_TARGETS.map((t) => t.key));

/** True when the mapping takes a punch card column. */
export function mapsPunchCards(mapping: readonly string[]): boolean {
  return mapping.some((target) => PUNCH_KEYS.has(target));
}

/** True when both columns a card needs are mapped: the product and the remaining entries. */
export function punchMappingComplete(mapping: readonly string[]): boolean {
  return mapping.includes("punch_card") && mapping.includes("punch_remaining");
}

export const PUNCH_ADMINS_ONLY = "יתרות כרטיסייה מייבאים רק בעלים ומנהלי מערכת, בעסק שיש לו כרטיסיות. הסירו את העמודות מהמיפוי.";
export const PUNCH_MAPPING_INCOMPLETE = 'כדי לייבא יתרות כרטיסייה צריך למפות גם את "כרטיסייה" וגם את "כניסות שנותרו".';

export const punchRemainingUnknown = (raw: string) => `"${raw}" אינו מספר כניסות שנותרו (מספר שלם מ-1), ולכן הכרטיסייה לא נפתחה.`;
export const punchTotalUnknown = (raw: string) => `"${raw}" אינו מספר כניסות כולל (מספר שלם עד ${PUNCH_ENTRIES_MAX}), ולכן הכרטיסייה לא נפתחה.`;
export const punchDateUnknown = (raw: string) => `תוקף הכרטיסייה "${raw}" לא זוהה, ולכן הכרטיסייה לא נפתחה.`;
export const PUNCH_NO_PRODUCT = "יש כניסות או תוקף בשורה אבל אין כרטיסייה, ולכן לא נפתחה כרטיסייה.";
export const PUNCH_NO_REMAINING = "יש כרטיסייה בשורה אבל אין כניסות שנותרו, ולכן היא לא נפתחה.";
export const PUNCH_ROW_SKIPPED = "הכרטיסייה לא נפתחה כי השורה דולגה.";
export const PUNCH_FAILED = "הכרטיסייה לא נפתחה בגלל תקלה. אפשר לפתוח אותה בכרטיס איש הקשר.";

export type ImportPunchCard = { product: string; remaining: number; total: number | null; expiresOn: string | null };

const WHOLE = /^\d{1,4}$/;

/**
 * The row's punch card: no product and no number is none. A number that is not a whole count, a total under the remaining
 * entries or a date that is not a day opens nothing and says so (never guessed). The product is matched by the database.
 */
export function importPunchCard(
  product: string | undefined,
  remaining: string | undefined,
  total: string | undefined,
  expires: string | undefined,
): { card: ImportPunchCard | null; warning: string | null } {
  const name = product?.trim() ?? "";
  const left = remaining?.trim() ?? "";
  const all = total?.trim() ?? "";
  const day = expires?.trim() ?? "";
  if (!name && !left && !all && !day) return { card: null, warning: null };
  if (!name) return { card: null, warning: PUNCH_NO_PRODUCT };
  if (!left) return { card: null, warning: PUNCH_NO_REMAINING };
  if (!WHOLE.test(left) || Number(left) < 1 || Number(left) > PUNCH_ENTRIES_MAX) return { card: null, warning: punchRemainingUnknown(left) };
  let totalCount: number | null = null;
  if (all) {
    if (!WHOLE.test(all) || Number(all) < Number(left) || Number(all) > PUNCH_ENTRIES_MAX) return { card: null, warning: punchTotalUnknown(all) };
    totalCount = Number(all);
  }
  let expiresOn: string | null = null;
  if (day) {
    expiresOn = parseDateCell(day);
    if (!expiresOn) return { card: null, warning: punchDateUnknown(day) };
  }
  return { card: { product: name.slice(0, 200), remaining: Number(left), total: totalCount, expiresOn }, warning: null };
}

export type PunchResult = "written" | "exists" | "refused" | "invalid" | "product" | "product_ambiguous" | "entries" | "date";

/** The warning of a card the database did not open (public.import_punch_cards' answer); null when it was opened. */
export function punchResultWarning(result: PunchResult | undefined, product: string): string | null {
  switch (result) {
    case "written":
      return null;
    case "exists":
      return `לאיש הקשר כבר יש כרטיסייה מיובאת של "${product}", ולכן לא נפתחה עוד אחת.`;
    case "product":
      return `לא נמצאה כרטיסייה פעילה בשם או במק"ט "${product}", ולכן הכרטיסייה לא נפתחה.`;
    case "product_ambiguous":
      return `יש כמה כרטיסיות בשם "${product}", ולכן הכרטיסייה לא נפתחה. כתבו בקובץ את המק"ט.`;
    case "entries":
      return "מספר הכניסות שנותרו גדול ממספר הכניסות בכרטיסייה, ולכן היא לא נפתחה.";
    case "date":
      return "תוקף הכרטיסייה צריך להיות מהיום ועד עשר שנים קדימה, ולכן היא לא נפתחה.";
    case "refused":
      return "אין הרשאה לפתוח כרטיסייה לאיש הקשר הזה, ולכן היא לא נפתחה.";
    default:
      return PUNCH_FAILED;
  }
}

/** public.import_punch_cards' caps: items and imported (already used) entries per call. */
export const PUNCH_CALL_ITEMS_MAX = 1000;
export const PUNCH_CALL_USED_MAX = 20_000;

/**
 * The calls a chunk's cards are sent in: at most PUNCH_CALL_ITEMS_MAX cards, and the entries known to be used (total minus
 * remaining, when the file gives the total) at most PUNCH_CALL_USED_MAX. A card without a total takes the product's
 * entries in the database, unknown here; a call the database refuses for that (import_punch_card:too_many_entries) is
 * split in two and sent again (server.ts).
 */
export function punchCallSlices<T extends { card: ImportPunchCard }>(work: readonly T[]): T[][] {
  const slices: T[][] = [];
  let current: T[] = [];
  let used = 0;
  for (const w of work) {
    const own = w.card.total === null ? 0 : w.card.total - w.card.remaining;
    if (current.length > 0 && (current.length >= PUNCH_CALL_ITEMS_MAX || used + own > PUNCH_CALL_USED_MAX)) {
      slices.push(current);
      current = [];
      used = 0;
    }
    current.push(w);
    used += own;
  }
  if (current.length > 0) slices.push(current);
  return slices;
}

/** How many rows of the file carry a card (the wizard's preview count). */
export function punchRowCount(rows: readonly string[][], mapping: readonly string[]): number {
  const column = mapping.indexOf("punch_card");
  if (column < 0) return 0;
  return rows.filter((row) => String(row[column] ?? "").trim() !== "").length;
}

/** The wizard's count line: how many rows of the file would open a card. */
export function punchRowsText(count: number): string {
  if (count === 0) return "אין בקובץ שורות עם כרטיסייה.";
  return count === 1 ? "שורה אחת בקובץ תפתח כרטיסייה." : `${count.toLocaleString("he-IL")} שורות בקובץ יפתחו כרטיסייה.`;
}

/** What the wizard says when a punch card column is mapped. */
export const PUNCH_HINTS = [
  "כל שורה עם כרטיסייה פותחת כרטיסייה פעילה אחת לאיש הקשר, בלי תשלום (כמו הפעלה ידנית). היא נספרת בדוח הכרטיסיות כ\"הופעלה ידנית\".",
  'הכרטיסייה נמצאת לפי המק"ט, ואם אין כזה לפי שם המוצר. מוצר שלא נמצא, או כמה מוצרים באותו שם, לא מנחשים: השורה מדווחת.',
  'בלי עמודת "סה"כ כניסות" נלקח מספר הכניסות של המוצר. בלי עמודת תוקף, התוקף נספר מהיום לפי המוצר.',
  "על כרטיסייה מיובאת לא נשלחת התראה על מה שכבר היה לפני הייבוא.",
  "ביטול הייבוא (בידי בעלים או מנהל מערכת) מבטל את הכרטיסיות שנפתחו בו. כרטיסייה שכבר נוצלה בה כניסה, הועברה או שונתה נשארת.",
];

/**
 * The sentence added to "הייבוא בוטל." about the punch cards (public.undo_import / undo_own_import answer `punch_cards`
 * and `punch_cards_kept` only when there were any); "" otherwise.
 */
export function punchCardsUndoneText(cancelled: number | null | undefined, kept: number | null | undefined): string {
  const parts: string[] = [];
  if (cancelled && cancelled > 0) parts.push(cancelled === 1 ? " גם הכרטיסייה שנפתחה בו בוטלה." : ` גם ${cancelled} הכרטיסיות שנפתחו בו בוטלו.`);
  if (kept && kept > 0) parts.push(kept === 1 ? " כרטיסייה אחת שנפתחה בו נשארה פעילה." : ` ${kept} כרטיסיות שנפתחו בו נשארו פעילות.`);
  return parts.join("");
}

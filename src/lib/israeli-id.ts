/**
 * Israeli ID numbers (ת"ז) and company / dealer numbers (ח.פ., ע.מ.) share one
 * format: 9 digits, the last a check digit (CON-04). Shorter numbers are padded
 * with leading zeros; all zeros is refused. Mirrored in the database by app.valid_israeli_id().
 */

/**
 * The characters a number is read without (owner (892) ב): space, tab, CR, LF, no-break space U+00A0, the dashes
 * U+2010..U+2014, the minus sign U+2212, the maqaf U+05BE and the ASCII hyphen. = the class of app.company_tax_id_norm /
 * app.check_company_tax_id (migration _api_whatsapp_completions.sql); both run tests/unit/fixtures/israeli-id-strip.json.
 */
export const ISRAELI_ID_STRIP = /[ \t\r\n\u00a0\u2010-\u2014\u2212\u05be-]/g;

/** The 9 digits of a valid number (spaces and dashes ignored), or null. */
export function israeliIdNumber(text: string): string | null {
  const digits = text.replace(ISRAELI_ID_STRIP, "");
  if (!/^\d{5,9}$/.test(digits)) return null;
  const padded = digits.padStart(9, "0");
  // all zeros passes the check digit but is never a real number
  if (padded === "000000000") return null;
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    const step = Number(padded[i]) * ((i % 2) + 1);
    sum += step > 9 ? step - 9 : step;
  }
  return sum % 10 === 0 ? padded : null;
}

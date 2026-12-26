import type { QuoteLine } from "./queries";
import { choiceTotals } from "./optional-choice";

/**
 * QUO-21: a quote with 2..3 alternatives (package A, B, C). An alternative is a group of optional item lines
 * (quote_lines.alternative, 1-based) with its name on the quote (quotes.alternative_names). Picking alternative k is
 * QUO-08's optional-line choice with exactly the lines of k ticked; the database refuses any other choice
 * (app.quote_choice_alternative). A line with no alternative counts in every alternative (or is an ordinary optional line).
 */

export const ALTERNATIVES_MIN = 2;
export const ALTERNATIVES_MAX = 3;
export const ALTERNATIVE_NAME_MAX = 60;
export const ALTERNATIVE_NAMES_INVALID = `לחלופות צריך 2 או 3 שמות שונים, עד ${ALTERNATIVE_NAME_MAX} תווים כל אחד. תקנו את השמות ונסו שוב.`;

type Totals = { vatRateBp: number | null; pricesIncludeVat: boolean; discountBp: number | null; discountAgorot: number | null };

export type QuoteAlternative = { key: number; name: string; lineIds: string[] };

/** The alternatives that hold at least one item line, in order (none = a quote without alternatives). */
export function quoteAlternatives(names: readonly string[] | null | undefined, lines: readonly QuoteLine[]): QuoteAlternative[] {
  if (!names || names.length < ALTERNATIVES_MIN) return [];
  return names
    .map((name, index) => ({
      key: index + 1,
      name,
      lineIds: lines.filter((line) => line.kind === "item" && line.alternative === index + 1).map((line) => line.id),
    }))
    .filter((alternative) => alternative.lineIds.length > 0);
}

/** The name of a line's alternative, or null. */
export function lineAlternativeName(line: Pick<QuoteLine, "alternative">, names: readonly string[] | null | undefined): string | null {
  if (!line.alternative || !names) return null;
  return names[line.alternative - 1] ?? null;
}

/** An optional line the customer ticks on its own (not part of an alternative). */
export const isExtraOptional = (line: Pick<QuoteLine, "kind" | "isOptional" | "alternative">) => line.kind === "item" && line.isOptional && !line.alternative;

/** The ticked lines of a choice: the alternative's lines and the extras. */
export function alternativeChoice(alternatives: readonly QuoteAlternative[], picked: number | null, extras: readonly string[]): string[] {
  const lines = alternatives.find((a) => a.key === picked)?.lineIds ?? [];
  return [...lines, ...extras];
}

/** Each alternative's total with VAT (the extras ticked included); null when a discount is larger than the choice. */
export function alternativeTotals(quote: Totals, lines: readonly QuoteLine[], alternatives: readonly QuoteAlternative[], extras: readonly string[] = []): Map<number, number | null> {
  const out = new Map<number, number | null>();
  for (const alternative of alternatives) {
    const result = choiceTotals(quote, lines, alternativeChoice(alternatives, alternative.key, extras));
    out.set(alternative.key, result.ok ? result.totals.totalAgorot : null);
  }
  return out;
}

/** The names as a person typed them: trimmed, 2..3, distinct, 1..60 characters, no control characters; else null. */
export function cleanAlternativeNames(raw: readonly string[]): string[] | null {
  const names = raw.map((name) => name.trim()).filter((name) => name.length > 0);
  if (names.length < ALTERNATIVES_MIN || names.length > ALTERNATIVES_MAX) return null;
  if (names.some((name) => [...name].length > ALTERNATIVE_NAME_MAX || /\p{Cc}/u.test(name))) return null;
  if (new Set(names).size !== names.length) return null;
  return names;
}

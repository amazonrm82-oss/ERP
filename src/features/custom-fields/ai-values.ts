// Owner's answer (815) ב, 21 December 2026: the values an AI step wrote into a field marked sensitive stay, and owners and
// admins see how many in the field's settings ("AI כתב N ערכים בשדה הזה") with "ניקוי ערכי AI". Counts only, never the
// values. The rule of which value is AI's lives in the database (public.ai_field_values_count / _clear, migration
// _ai_field_values_clear.sql); these are the texts and the reading of its answers.

/** What public.ai_field_values_count answered for one field: null = nothing to show (not allowed, not sensitive, 0). */
export type AiFieldValues = { count: number; more: boolean };

export const AI_VALUES_TEXTS = {
  button: "ניקוי ערכי AI",
  confirmTitle: (label: string) => `לנקות את ערכי ה-AI בשדה "${label}"?`,
  confirmDescription:
    "הערכים שנכתבו בשדה הזה על ידי AI יימחקו מהרשומות. ערכים שאדם שינה אחרי ה-AI נשארים. אי אפשר לבטל, והפעולה נרשמת ביומן הפעולות.",
  done: (cleared: number) => (cleared === 1 ? "נוקה ערך אחד שנכתב ב-AI." : `נוקו ${cleared} ערכים שנכתבו ב-AI.`),
  more: (cleared: number) => (cleared === 1 ? "נוקה ערך אחד, נשארו עוד, לחצו שוב" : `נוקו ${cleared} ערכים, נשארו עוד, לחצו שוב`),
  failed: "הניקוי לא הצליח. נסו שוב.",
} as const;

/** The line under a sensitive field: "AI כתב N ערכים בשדה הזה"; "לפחות" when only part of the records was checked. */
export function aiValuesLine(values: AiFieldValues): string {
  if (values.count === 1 && !values.more) return "AI כתב ערך אחד בשדה הזה";
  return values.more ? `AI כתב לפחות ${values.count} ערכים בשדה הזה` : `AI כתב ${values.count} ערכים בשדה הזה`;
}

/** Reads public.ai_field_values_count's answer; null when there is nothing to show. */
export function parseAiValuesCount(raw: unknown): AiFieldValues | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as { allowed?: unknown; sensitive?: unknown; count?: unknown; more?: unknown };
  if (r.allowed !== true || r.sensitive !== true || typeof r.count !== "number" || !Number.isInteger(r.count) || r.count <= 0) return null;
  return { count: r.count, more: r.more === true };
}

/** Reads public.ai_field_values_clear's answer; null for a shape it does not know. */
export function parseAiValuesCleared(raw: unknown): { cleared: number; more: boolean; nextAfter: string | null } | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as { cleared?: unknown; more?: unknown; next_after?: unknown };
  if (typeof r.cleared !== "number" || !Number.isInteger(r.cleared) || r.cleared < 0) return null;
  const more = r.more === true;
  const nextAfter = typeof r.next_after === "string" ? r.next_after : null;
  if (more && nextAfter === null) return null;
  return { cleared: r.cleared, more, nextAfter };
}

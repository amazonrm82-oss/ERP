// AI-04 (open question 698, built as (א) meanwhile): the business's tone for AI message drafts, a closed list on
// public.ai_settings.tone (migration ai_tone; tests/unit/ai-record.test.ts compares the two). null = no tone given.

export const AI_TONES = ["formal", "friendly", "brief"] as const;
export type AiTone = (typeof AI_TONES)[number];

export function isAiTone(value: unknown): value is AiTone {
  return typeof value === "string" && (AI_TONES as readonly string[]).includes(value);
}

/** The settings screen's names. */
export const AI_TONE_LABELS: Record<AiTone, string> = {
  formal: "רשמי",
  friendly: "ידידותי",
  brief: "קצר וענייני",
};

/** The one fixed sentence the model gets for each tone (ours, never text a person typed). */
export const AI_TONE_INSTRUCTIONS: Record<AiTone | "none", string> = {
  formal: "כתוב בטון רשמי ומכבד, בפנייה בגוף שני.",
  friendly: "כתוב בטון ידידותי וחם, אבל מקצועי.",
  brief: "כתוב קצר וענייני: שניים-שלושה משפטים, בלי הקדמות.",
  none: "כתוב בטון מקצועי ונעים.",
};

// AI-04 (owner's answer (698) ג, 11 December 2026): besides the list, owners and admins write the business's own voice, up to
// this many characters, added to every message draft (public.ai_settings.tone_note, migration ai_tone_note; the unit test
// compares the two). One line: no control characters, new lines included.
export const AI_TONE_NOTE_MAX = 300;

/**
 * The voice as it may be stored: trimmed, inner runs of white space folded to one space (so a new line typed in the box
 * becomes a space), null when empty; `false` when it is too long or holds a control or format character the database
 * refuses.
 */
export function cleanToneNote(raw: string): string | null | false {
  const value = raw.replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();
  if (value === "") return null;
  if ([...value].length > AI_TONE_NOTE_MAX) return false;
  if (/[\u0000-\u001f\u007f-\u009f]/.test(value)) return false;
  return value;
}

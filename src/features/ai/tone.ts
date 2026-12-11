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

// AI-04 (owner's answers (698) ג and (710) ב, 11 December 2026): besides the list, owners and admins write the business's
// own voice, up to this many characters, on several lines if they like, added to every message draft
// (public.ai_settings.tone_note, migration ai_tone_note; the unit test compares the two). A line break is "\n" only.
export const AI_TONE_NOTE_MAX = 300;

/**
 * The voice as it may be stored: "\r\n" and "\r" folded to "\n", tabs to spaces, runs of spaces folded and trimmed on
 * each line, more than one empty line folded to one, then trimmed; null when empty; `false` when it is too long or holds
 * another control character the database refuses.
 */
export function cleanToneNote(raw: string): string | null | false {
  const value = raw
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, " ")
    .split("\n")
    .map((line) => line.replace(/ {2,}/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (value === "") return null;
  if ([...value].length > AI_TONE_NOTE_MAX) return false;
  if (/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(value)) return false;
  return value;
}

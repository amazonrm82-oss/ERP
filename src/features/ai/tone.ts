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

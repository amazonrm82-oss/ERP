// AIX-05 (owner's answer 1141 ב): the business's own knowledge for AI reply drafts (opening hours, services, common
// questions), kept on public.ai_settings.knowledge_text (migration ai_reply_draft; tests/unit/ai-reply-draft.test.ts reads it
// and compares). Owners and admins write it on /settings/ai. A line break is "\n" only. Pure.

export const AI_KNOWLEDGE_MAX = 2000;

// the bidi and other invisible format characters the database refuses (U+00AD, U+061C, U+200B..U+200F, U+202A..U+202E,
// U+2060..U+2064, U+2066..U+2069, U+FEFF); they are dropped here before saving. The line and paragraph separators
// (U+2028/U+2029), which the database refuses too, are folded to a line break.
const INVISIBLE = /[\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;

/**
 * The knowledge as it may be stored: bidi and invisible format characters dropped, "\r\n", "\r", U+2028 and U+2029 folded to "\n", tabs
 * to spaces, runs of spaces folded and trimmed on each line, more than one empty line folded to one, then trimmed; null
 * when empty; `false` when it is too long or holds another control character the database refuses.
 */
export function cleanKnowledgeText(raw: string): string | null | false {
  const value = raw
    .replace(INVISIBLE, "")
    .replace(/\r\n?|[\u2028\u2029]/g, "\n")
    .replace(/\t/g, " ")
    .split("\n")
    .map((line) => line.replace(/ {2,}/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (value === "") return null;
  if ([...value].length > AI_KNOWLEDGE_MAX) return false;
  if (/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(value)) return false;
  return value;
}

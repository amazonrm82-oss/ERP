// AI-01 / AI-02: the closed list of AI action kinds. Credits mirror app.ai_action_credits() (last defined in migration ai_merge_report_questions)
// (tests/unit/ai-layer.test.ts reads the migration and compares); every kind is 1 credit (owner (691) א) but the document
// scan, 2 (owner (866) ב). The model tier
// is the app's only (owner (692) ג): short actions go to the Haiku model, summaries to the Sonnet model
// (providers/anthropic.ts maps a tier to a model id).

export type AiModelTier = "short" | "summary";

export const AI_ACTIONS = {
  // AI-03: a paragraph that sums up the history with the customer and the next step
  record_summary: { credits: 1, tier: "summary" },
  // AI-04: a Hebrew message drafted from the record's context, in the business's tone
  draft_message: { credits: 1, tier: "short" },
  // AI-05: fields suggested from a free message or note
  extract_fields: { credits: 1, tier: "short" },
  // AI-06, used since AIX-07 for a conversation summary (owner (736) ב: labelled "סיכום שיחה")
  voice_note: { credits: 1, tier: "short" },
  // AIX-01: setup suggested from a description of the business
  setup_suggest: { credits: 1, tier: "summary" },
  // AIX-02: column mapping and fixes for a messy import file
  import_suggest: { credits: 1, tier: "short" },
  // AIX-03: the order and wording of "what's next"
  next_actions: { credits: 1, tier: "short" },
  // AIX-04: a draft automation rule from a sentence
  automation_draft: { credits: 1, tier: "short" },
  // BIZ-06: a photo of a business card read into proposed fields of a new lead or contact (the only kind that carries an
  // image; owner questions 744-746 built as (א): 1 credit, the image never stored). Migration ai_card_scan.
  card_scan: { credits: 1, tier: "short" },
  // BIZ-06 completion: a photo of a document (an order form, a letter, an inquiry form) read into proposed fields of a new
  // lead or contact, the inquiry's text included; carries an image or a one-page PDF. 2 credits (owner (866) ב). Migration
  // ai_document_scan.
  document_scan: { credits: 2, tier: "short" },
  // AI-07: a sentence turned into a list's advanced filter (the person sees and edits it before applying). 1 credit.
  // Migration ai_list_filter.
  list_filter: { credits: 1, tier: "short" },
  // AIX-05 (owner 1141 ב): a DRAFT reply to the customer's latest WhatsApp messages from the business's own knowledge text; the
  // rep edits and sends it through the existing path, nothing is sent automatically. 1 credit. Migration ai_reply_draft.
  reply_draft: { credits: 1, tier: "short" },
  // AI-08 (owner 1141 ב): a question about the reports mapped to one built-in report and its filters (the report runs with the
  // person's own session; the model never sees its numbers). 1 credit. Migration ai_merge_report_questions.
  report_question: { credits: 1, tier: "short" },
  // AI-08: the duplicate pairs the existing rules found, ranked and explained, with which values to keep (the merge stays the
  // merge screen). 1 credit. Migration ai_merge_report_questions.
  merge_suggest: { credits: 1, tier: "short" },
} as const satisfies Record<string, { credits: number; tier: AiModelTier }>;

export type AiAction = keyof typeof AI_ACTIONS;

export function isAiAction(value: unknown): value is AiAction {
  return typeof value === "string" && Object.hasOwn(AI_ACTIONS, value);
}

/** BIZ-06: the only action kinds that may send an image to the provider (runAiAction refuses an image for any other). */
export const AI_IMAGE_ACTIONS: ReadonlySet<AiAction> = new Set<AiAction>(["card_scan", "document_scan"]);

/** BIZ-06 completion (owner (867) ב): the only action kind that may send a one-page PDF to the provider. */
export const AI_DOCUMENT_ACTIONS: ReadonlySet<AiAction> = new Set<AiAction>(["document_scan"]);

/** The screens' Hebrew names of the action kinds. */
export const AI_ACTION_LABELS: Record<AiAction, string> = {
  record_summary: "סיכום רשומה",
  draft_message: "ניסוח הודעה",
  extract_fields: "חילוץ שדות",
  voice_note: "סיכום שיחה",
  setup_suggest: "הצעת הקמה",
  import_suggest: "הצעות לייבוא",
  next_actions: "מה הלאה",
  automation_draft: "טיוטת אוטומציה",
  card_scan: "סריקת כרטיס",
  document_scan: "סריקת מסמך",
  list_filter: "סינון בשפה חופשית",
  reply_draft: "טיוטת תשובה ללקוח",
  report_question: "שאלה על הדוחות",
  merge_suggest: "הצעות מיזוג",
};

/**
 * AUT-14 (owner (701) ב): the automation step's two action kinds, paid from the automations' own cap (20% of the month's
 * credits). Mirrors app.ai_automation_action_credits() in migration ai_automation_step (tests/unit/ai-automation-step.test.ts
 * reads it); never taken by a person (runAiAction knows only AI_ACTIONS).
 */
export const AI_AUTOMATION_ACTIONS = {
  automation_summary: { credits: 1, tier: "summary" },
  automation_classify: { credits: 1, tier: "short" },
} as const satisfies Record<string, { credits: number; tier: AiModelTier }>;

export type AiAutomationAction = keyof typeof AI_AUTOMATION_ACTIONS;

export function isAiAutomationAction(value: unknown): value is AiAutomationAction {
  return typeof value === "string" && Object.hasOwn(AI_AUTOMATION_ACTIONS, value);
}

export const AI_AUTOMATION_ACTION_LABELS: Record<AiAutomationAction, string> = {
  automation_summary: "סיכום באוטומציה",
  automation_classify: "סיווג באוטומציה",
};

/** The Hebrew name of any logged action kind (a person's or an automation's); an unknown code as it is. */
export function aiActionLabel(action: string): string {
  if (isAiAction(action)) return AI_ACTION_LABELS[action];
  if (isAiAutomationAction(action)) return AI_AUTOMATION_ACTION_LABELS[action];
  return action;
}

/** The log's outcome codes, in Hebrew. */
export const AI_OUTCOME_LABELS: Record<string, string> = {
  pending: "בתהליך",
  ok: "הצליח",
  refused: "המודל סירב",
  provider_error: "תקלה אצל הספק",
  timeout: "לא נענה בזמן",
  not_sent: "לא נשלח (הקרדיט הוחזר)",
  // (715) ב: a reservation nobody finished within 10 minutes
  expired: "לא הושלמה, הקרדיטים הוחזרו",
};

/** Owner (691) א: at most this many words of text go to the provider in one action. */
export const AI_MAX_INPUT_WORDS = 3000;

/** Review M2: and at most this many characters (UTF-16 code units), the newest kept, whatever the word count. */
export const AI_MAX_INPUT_CHARS = 40_000;

/**
 * Owner (691) א: keep only the NEWEST part of the text, cut from the start by words, so at most `maxWords` words are
 * sent. Words are runs of non-space characters; the kept part starts at a word, its own spacing unchanged. Pure.
 */
export function trimToNewestWords(text: string, maxWords: number = AI_MAX_INPUT_WORDS): { text: string; trimmed: boolean } {
  const limit = Math.max(0, Math.floor(maxWords));
  const starts: number[] = [];
  const word = /\S+/g;
  let match: RegExpExecArray | null;
  while ((match = word.exec(text)) !== null) starts.push(match.index);
  if (starts.length <= limit) return { text, trimmed: false };
  if (limit === 0) return { text: "", trimmed: true };
  return { text: text.slice(starts[starts.length - limit]), trimmed: true };
}

/**
 * Review M2: keep only the newest `maxChars` characters, never starting in the middle of a surrogate pair. Pure.
 */
export function trimToNewestChars(text: string, maxChars: number = AI_MAX_INPUT_CHARS): { text: string; trimmed: boolean } {
  const limit = Math.max(0, Math.floor(maxChars));
  if (text.length <= limit) return { text, trimmed: false };
  let kept = text.slice(text.length - limit);
  const first = kept.charCodeAt(0);
  if (first >= 0xdc00 && first <= 0xdfff) kept = kept.slice(1);
  return { text: kept, trimmed: true };
}

/** The text one action sends: the newest 3,000 words, then the newest 40,000 characters; trimmed when either cut. */
export function trimAiInput(text: string): { text: string; trimmed: boolean } {
  const byWords = trimToNewestWords(text);
  const byChars = trimToNewestChars(byWords.text);
  return { text: byChars.text, trimmed: byWords.trimmed || byChars.trimmed };
}

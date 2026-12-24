import "server-only";

import { errorCode } from "@/lib/db-read";
import { dbErrorMessage } from "@/lib/errors";
import { logEvent } from "@/lib/log";
import { createClient } from "@/lib/supabase/server";

import { AI_ACTIONS, AI_DOCUMENT_ACTIONS, AI_IMAGE_ACTIONS, isAiAction, trimAiInput, type AiAction } from "./actions";
import { aiProvider } from "./providers/select";
import type { AiDocument, AiImage, AiProvider } from "./providers/types";
import { AI_TEXTS, aiNotYetText } from "./texts";

// `cut`: the answer stopped at the provider's length cap; the caller shows it as partial (AI_TEXTS.cut)
export type AiActionResult = { ok: true; text: string; trimmed: boolean; cut: boolean } | { ok: false; message: string };

type Options = {
  // the action's fixed instructions (ours); the default asks for a short Hebrew answer
  system?: string;
  maxTokens?: number;
  // tests hand a provider; the app reads AI_PROVIDER
  provider?: AiProvider | null;
  // BIZ-06: one image, only for an action of AI_IMAGE_ACTIONS (card_scan, document_scan); never logged or stored
  image?: AiImage;
  // BIZ-06 completion: one ONE-page PDF, only for an action of AI_DOCUMENT_ACTIONS (document_scan); never logged or stored
  document?: AiDocument;
};

const DEFAULT_SYSTEM = "אתה עוזר בתוך מערכת CRM של עסק ישראלי. ענה בעברית, קצר וברור, רק על סמך הטקסט שקיבלת.";

/**
 * AI-01 / AI-02: the one server entry for every AI action, run with the signed-in person's own session. In order:
 * 1. a known action kind (closed list, actions.ts), a provider configured (else "not available", nothing taken);
 * 2. the text trimmed to its newest 3,000 words and 40,000 characters (owner (691) א, review M2; only the flag is logged);
 * 3. public.ai_credit_take: the database judges the person (active, not a viewer, no support session, 60 an hour), the
 *    business (writable, AI switched on) and the month's quota under one lock, keeps a log row with no text, and answers
 *    a one-time finish token (review H1). The token stays in this function: never returned, logged or sent to a browser;
 * 4. one provider call with only this business's text; nothing is kept between calls;
 * 5. public.ai_usage_finish with that token: the outcome, the model actually used, the token counts and whether the
 *    answer was cut; a request that surely never ran at the provider gives its credit back.
 * The text and the answer are never logged or stored by this layer. The caller shows the answer for the person to
 * confirm before anything is saved or sent (AI-04, AI-05).
 */
export async function runAiAction(orgId: string, action: AiAction, input: string, options: Options = {}): Promise<AiActionResult> {
  if (!isAiAction(action)) return { ok: false, message: AI_TEXTS.unavailable };
  // BIZ-06: only a card or document scan may carry an image; refused before any credit is taken
  if (options.image !== undefined && !AI_IMAGE_ACTIONS.has(action)) return { ok: false, message: AI_TEXTS.unavailable };
  if (options.document !== undefined && (!AI_DOCUMENT_ACTIONS.has(action) || options.image !== undefined)) return { ok: false, message: AI_TEXTS.unavailable };
  const provider = options.provider === undefined ? aiProvider() : options.provider;
  if (!provider) return { ok: false, message: AI_TEXTS.unavailable };

  const { text, trimmed } = trimAiInput(typeof input === "string" ? input : "");
  if (text.trim() === "") return { ok: false, message: AI_TEXTS.empty };

  const supabase = await createClient();
  const taken = await supabase.rpc("ai_credit_take", { p_org: orgId, p_action: action, p_input_trimmed: trimmed });
  if (taken.error) {
    if (taken.error.hint === "ai:off") return { ok: false, message: AI_TEXTS.off };
    if (taken.error.hint === "ai:not_yet") return { ok: false, message: await notYetMessage(supabase) };
    return { ok: false, message: dbErrorMessage(taken.error, AI_TEXTS.unavailable) };
  }
  const reserved = taken.data as { usage_id?: unknown; finish_token?: unknown } | null;
  const usageId = reserved?.usage_id;
  const finishToken = reserved?.finish_token;
  if (typeof usageId !== "string" || typeof finishToken !== "string") return { ok: false, message: AI_TEXTS.unavailable };

  const result = await provider.complete({
    tier: AI_ACTIONS[action].tier,
    system: options.system ?? DEFAULT_SYSTEM,
    input: text,
    maxTokens: options.maxTokens,
    ...(options.image ? { image: options.image } : {}),
    ...(options.document ? { document: options.document } : {}),
  });

  // a failed record keeps the credit counted (the safe side); the answer is still the person's
  const finished = await supabase.rpc("ai_usage_finish", {
    p_org: orgId,
    p_usage: usageId,
    p_token: finishToken,
    p_outcome: result.ok ? "ok" : result.code,
    p_model: result.model,
    p_input_tokens: result.inputTokens ?? null,
    p_output_tokens: result.outputTokens ?? null,
    p_output_cut: result.ok ? result.cut === true : false,
  });
  if (finished.error) logEvent("warn", "ai.finish_failed", { org_id: orgId, code: errorCode(finished.error) });

  if (result.ok) return { ok: true, text: result.text, trimmed, cut: result.cut === true };
  if (result.code === "not_sent") return { ok: false, message: AI_TEXTS.notSent };
  if (result.code === "refused") return { ok: false, message: AI_TEXTS.refused };
  return { ok: false, message: AI_TEXTS.providerFailed };
}

// (714) ב: "יכולות ה-AI ייפתחו ב-<date>"; a failed read still says it is not open yet
async function notYetMessage(supabase: Awaited<ReturnType<typeof createClient>>): Promise<string> {
  const availability = await supabase.rpc("ai_availability");
  const opensOn = (availability.data as { opens_on?: unknown } | null)?.opens_on;
  return aiNotYetText(!availability.error && typeof opensOn === "string" ? opensOn : null);
}

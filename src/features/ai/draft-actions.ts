"use server";

import { z } from "zod";

import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { actionContext } from "@/lib/action-context";
import { fail, ok, type ActionResult } from "@/lib/action-result";
import { errorCode } from "@/lib/db-read";
import { NOT_FOUND } from "@/lib/errors";
import { serverLog } from "@/lib/log-server";
import { logRecordView } from "@/features/record-views/log-server";

import { AI_DRAFT_CHANNELS, AI_DRAFT_INSTRUCTION_MAX, AI_DRAFT_TEXTS, cleanDraft, draftInput, draftSystem, splitEmailDraft, voiceText } from "./draft-ai";
import { AI_RECORD_KINDS } from "./record-ai";
import { readRecordFacts } from "./record-facts-server";
import { runAiAction } from "./run-server";
import { AI_TONES, isAiTone } from "./tone";

// AI-04: the draft; `subject` only for an email draft to copy (704 ב)
export type AiDraftAnswer = { text: string; subject: string | null; trimmed: boolean; cut: boolean };

const recordKindArg = z.enum(AI_RECORD_KINDS);
const channelArg = z.enum(AI_DRAFT_CHANNELS);
const instructionArg = z.string().max(AI_DRAFT_INSTRUCTION_MAX * 4);
// AI-04 (709 ב): the tone the person picked for this draft, from the closed list ("none" = no tone); absent = the business's
const optionsArg = z.object({ withSubject: z.boolean().optional(), tone: z.enum([...AI_TONES, "none"]).optional() }).strict();

/**
 * AI-04: a message to the customer drafted from the record and the person's short instruction, in the business's tone.
 * Only the draft is answered: the person edits it and sends it through the existing send path, or copies it (an email or
 * SMS draft beside the card's template-only sends, owner (704) ב); nothing is sent or saved here. The business's own
 * voice (698 ג) goes with every draft, in its own block. `withSubject` asks an email draft for a suggested subject.
 */
export async function draftMessageAction(
  orgId: string,
  kind: string,
  recordId: string,
  channel: string,
  instruction: string,
  options: { withSubject?: boolean; tone?: string } = {},
): Promise<ActionResult<AiDraftAnswer>> {
  if (!validArg(recordKindArg, kind) || !validArg(channelArg, channel) || !validArg(instructionArg, instruction) || !validArg(optionsArg, options)) {
    return fail(INVALID_ARGS);
  }
  const context = await actionContext(orgId, recordId);
  if (!context.ok) return context;
  const [facts, settings] = await Promise.all([
    readRecordFacts(orgId, kind, recordId, context.user.id, { excludePrivate: true }),
    context.supabase.from("ai_settings").select("tone, tone_note").eq("organization_id", orgId).maybeSingle(),
  ]);
  if (!facts) return fail(NOT_FOUND);
  // PRV-05 (review L4): the record was read for this person; noted like a view of its page (sensitive mode only)
  await logRecordView(orgId, kind, recordId);
  // a tone that cannot be read is no tone (the draft still comes out professional); one redacted line (review L7)
  if (settings.error) await serverLog("warn", "ai.tone_read_failed", { org_id: orgId, code: errorCode(settings.error) });
  const businessTone = !settings.error && isAiTone(settings.data?.tone) ? settings.data.tone : null;
  const tone = options.tone === undefined ? businessTone : isAiTone(options.tone) ? options.tone : null;
  const voice = !settings.error && typeof settings.data?.tone_note === "string" ? voiceText(settings.data.tone_note) : "";
  const withSubject = options.withSubject === true && channel === "email";
  const system = draftSystem(channel, tone, { hasVoice: voice !== "", withSubject, forDeal: kind === "deal" });
  const result = await runAiAction(orgId, "draft_message", draftInput(facts, instruction, voice), { system });
  if (!result.ok) return fail(result.message);
  const cleaned = cleanDraft(result.text);
  const { subject, body } = withSubject ? splitEmailDraft(cleaned) : { subject: null, body: cleaned };
  if (body === "") return fail(AI_DRAFT_TEXTS.emptyDraft);
  return ok({ text: body, subject, trimmed: result.trimmed, cut: result.cut });
}

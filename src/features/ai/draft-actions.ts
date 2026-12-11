"use server";

import { z } from "zod";

import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { actionContext } from "@/lib/action-context";
import { fail, ok, type ActionResult } from "@/lib/action-result";
import { errorCode } from "@/lib/db-read";
import { NOT_FOUND } from "@/lib/errors";
import { serverLog } from "@/lib/log-server";
import { logRecordView } from "@/features/record-views/log-server";

import { AI_DRAFT_CHANNELS, AI_DRAFT_INSTRUCTION_MAX, AI_DRAFT_TEXTS, cleanDraft, draftInput, draftSystem } from "./draft-ai";
import { AI_RECORD_KINDS } from "./record-ai";
import { readRecordFacts } from "./record-facts-server";
import type { AiTextAnswer } from "./record-actions";
import { runAiAction } from "./run-server";
import { isAiTone } from "./tone";

const recordKindArg = z.enum(AI_RECORD_KINDS);
const channelArg = z.enum(AI_DRAFT_CHANNELS);
const instructionArg = z.string().max(AI_DRAFT_INSTRUCTION_MAX * 4);

/**
 * AI-04: a message to the customer drafted from the record and the person's short instruction, in the business's tone.
 * Only the draft is answered: the person edits it and sends it through the existing send path (nothing is sent here).
 */
export async function draftMessageAction(
  orgId: string,
  kind: string,
  recordId: string,
  channel: string,
  instruction: string,
): Promise<ActionResult<AiTextAnswer>> {
  if (!validArg(recordKindArg, kind) || !validArg(channelArg, channel) || !validArg(instructionArg, instruction)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, recordId);
  if (!context.ok) return context;
  const [facts, settings] = await Promise.all([
    readRecordFacts(orgId, kind, recordId, context.user.id, { excludePrivate: true }),
    context.supabase.from("ai_settings").select("tone").eq("organization_id", orgId).maybeSingle(),
  ]);
  if (!facts) return fail(NOT_FOUND);
  // PRV-05 (review L4): the record was read for this person; noted like a view of its page (sensitive mode only)
  await logRecordView(orgId, kind, recordId);
  // a tone that cannot be read is no tone (the draft still comes out professional); one redacted line (review L7)
  if (settings.error) await serverLog("warn", "ai.tone_read_failed", { org_id: orgId, code: errorCode(settings.error) });
  const tone = !settings.error && isAiTone(settings.data?.tone) ? settings.data.tone : null;
  const result = await runAiAction(orgId, "draft_message", draftInput(facts, instruction), { system: draftSystem(channel, tone) });
  if (!result.ok) return fail(result.message);
  const text = cleanDraft(result.text);
  if (text === "") return fail(AI_DRAFT_TEXTS.emptyDraft);
  return ok({ text, trimmed: result.trimmed, cut: result.cut });
}

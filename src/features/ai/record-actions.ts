"use server";

import { z } from "zod";

import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { actionContext } from "@/lib/action-context";
import { fail, ok, type ActionResult } from "@/lib/action-result";
import { NOT_FOUND } from "@/lib/errors";
import { logRecordView } from "@/features/record-views/log-server";

import { AI_RECORD_KINDS, summaryInput, SUMMARY_SYSTEM } from "./record-ai";
import { readRecordFacts } from "./record-facts-server";
import { runAiAction } from "./run-server";

const recordKindArg = z.enum(AI_RECORD_KINDS);

export type AiTextAnswer = { text: string; trimmed: boolean; cut: boolean };

/**
 * AI-03: a short summary of the record's history and the suggested next step. Read and sent with the person's own
 * session; shown only, never saved (open question 702, built as (א) meanwhile).
 */
export async function summarizeRecordAction(orgId: string, kind: string, recordId: string): Promise<ActionResult<AiTextAnswer>> {
  if (!validArg(recordKindArg, kind)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, recordId);
  if (!context.ok) return context;
  const facts = await readRecordFacts(orgId, kind, recordId, context.user.id);
  if (!facts) return fail(NOT_FOUND);
  // PRV-05 (review L4): the record was read for this person; noted like a view of its page (sensitive mode only)
  await logRecordView(orgId, kind, recordId);
  const result = await runAiAction(orgId, "record_summary", summaryInput(facts), { system: SUMMARY_SYSTEM });
  if (!result.ok) return fail(result.message);
  return ok({ text: result.text.trim(), trimmed: result.trimmed, cut: result.cut });
}

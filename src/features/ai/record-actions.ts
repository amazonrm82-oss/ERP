"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { actionContext } from "@/lib/action-context";
import { fail, ok, type ActionResult } from "@/lib/action-result";
import { dbErrorMessage, NOT_FOUND } from "@/lib/errors";
import type { ActivityInsert } from "@/lib/database.types";
import { recordPage } from "@/lib/record-types";
import { logRecordView } from "@/features/record-views/log-server";
import { sanitizeNote } from "@/features/activities/markdown";
import { SUBJECT_COLUMN } from "@/features/activities/schema";
import { plainMentions } from "@/features/whatsapp/templates";

import { AI_RECORD_KINDS, AI_SUMMARY_NOTE_TEXT_MAX, summaryNoteBody, summaryInput, SUMMARY_SYSTEM } from "./record-ai";
import { AI_RECORD_TEXTS } from "./texts";
import { readRecordFacts } from "./record-facts-server";
import { runAiAction } from "./run-server";

const recordKindArg = z.enum(AI_RECORD_KINDS);

export type AiTextAnswer = { text: string; trimmed: boolean; cut: boolean };

/**
 * AI-03: a short summary of the record's history and the suggested next step. Read and sent with the person's own
 * session; shown only. Owner's answer (702) ב: the person may then save it as a note (saveSummaryNoteAction), never
 * automatically.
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

const summaryTextArg = z.string().min(1).max(AI_SUMMARY_NOTE_TEXT_MAX);

/**
 * AI-03, owner's answer (702) ב: the summary that was shown, saved as an ordinary note on the record's timeline, only when
 * the person presses "שמירה כהערה". Written with the person's own session through the activities insert policy (whoever
 * may write a note there), not private, first line "סיכום AI" so it is visibly marked. The text is cleaned like any note
 * and mention tokens are flattened, so a name the model echoed from a note never notifies a colleague.
 */
export async function saveSummaryNoteAction(orgId: string, kind: string, recordId: string, text: string): Promise<ActionResult<{ id: string }>> {
  if (!validArg(recordKindArg, kind) || !validArg(summaryTextArg, text)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, recordId);
  if (!context.ok) return context;
  const body = summaryNoteBody(plainMentions(sanitizeNote(text)));
  if (body === null) return fail(AI_RECORD_TEXTS.summaryNoteEmpty);
  const row: ActivityInsert = { organization_id: orgId, type: "note", body, is_private: false };
  row[SUBJECT_COLUMN[kind]] = recordId;
  const { data, error } = await context.supabase.from("activities").insert(row).select("id").single();
  if (error) return fail(dbErrorMessage(error, AI_RECORD_TEXTS.summaryNoteFailed));
  revalidatePath(recordPage(kind, orgId, recordId));
  return ok({ id: data.id });
}

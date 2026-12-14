"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { booleanArg, INVALID_ARGS, validArg } from "@/lib/action-args";
import { actionContext } from "@/lib/action-context";
import { fail, ok, type ActionResult } from "@/lib/action-result";
import { isCalendarDate } from "@/lib/calendar-date";
import type { ActivityInsert, TaskInsert } from "@/lib/database.types";
import { dbErrorMessage, NOT_FOUND } from "@/lib/errors";
import { zonedIso } from "@/lib/format";
import { paths } from "@/lib/paths";
import { recordPage } from "@/lib/record-types";
import { logRecordView } from "@/features/record-views/log-server";
import { canEditRecordHint, getOrgContextAllowClosed } from "@/features/shell/queries";
import { getCalendarSettings } from "@/features/calendar-days/queries";
import type { CalendarSettings } from "@/features/calendar-days/holidays";
import { serverLog } from "@/lib/log-server";
import { sanitizeNote } from "@/features/activities/markdown";
import { SUBJECT_COLUMN } from "@/features/activities/schema";
import { TASK_TYPE_VALUES } from "@/features/tasks/schema";
import { plainMentions } from "@/features/whatsapp/templates";

import {
  AI_CALL_TEXTS,
  CALL_NOTES_MAX_CHARS,
  CALL_SUMMARY_KIND,
  CALL_SUMMARY_MAX,
  CALL_TASK_TITLE_MAX,
  CALL_TASKS_MAX,
  callNotesInput,
  callNotesSystem,
  callSummaryNoteBody,
  callTaskDue,
  callTaskWorkingDay,
  parseCallNotes,
  type CallTaskProposal,
} from "./call-notes-ai";
import { businessToday, readCallNotesState } from "./call-notes-server";
import { extractionProposals, type ExtractProposal } from "./extract-ai";
import { AI_RECORD_KINDS, oneLine } from "./record-ai";
import { seenThroughShareOrDeputy } from "./summary-access-server";
import { runAiAction } from "./run-server";
import { AI_TEXTS } from "./texts";

const recordKindArg = z.enum(AI_RECORD_KINDS);
const notesArg = z.string().max(CALL_NOTES_MAX_CHARS);
const tasksArg = z
  .array(
    z
      .object({
        title: z.string().min(1).max(CALL_TASK_TITLE_MAX),
        type: z.enum(TASK_TYPE_VALUES),
        dueDate: z.string().nullable(),
        // the proposal's notice (owner (739) ב), sent back with the task; never read: the date is moved again here
        moved: z.string().max(200).optional(),
      })
      .strict(),
  )
  .min(1)
  .max(CALL_TASKS_MAX);
const summaryArg = z.string().min(1).max(CALL_SUMMARY_MAX * 2);

export type CallNotesResult = {
  summary: string;
  tasks: CallTaskProposal[];
  // AI-05's proposals (for who may edit the lead, contact or deal), each against what the record holds now; a deal's
  // stage proposal carries its stage
  proposals: ExtractProposal[];
  trimmed: boolean;
  cut: boolean;
  // the save box starts ticked (owner (711) ב), and whether field proposals were asked at all
  private: boolean;
  withFields: boolean;
};

/**
 * AIX-07 (owner (722) ב): what was said in a call or meeting, pasted or dictated by the person, turned into a summary,
 * proposed tasks and proposed field values. Read and sent with the person's own session through runAiAction (action kind
 * 'voice_note', AI-06's, unused since (706) ג: "a spoken note turned into text and suggestions"); nothing is saved here.
 * Only the pasted text goes to the model, in its own neutralized block, with the record's allowed field list (labels
 * only: no values, no sensitive fields; none unless the server judges the person may edit a lead or contact).
 */
export async function analyzeCallNotesAction(
  orgId: string,
  kind: string,
  recordId: string,
  text: string,
): Promise<ActionResult<CallNotesResult>> {
  if (!validArg(recordKindArg, kind)) return fail(INVALID_ARGS);
  if (typeof text === "string" && text.length > CALL_NOTES_MAX_CHARS) return fail(AI_CALL_TEXTS.tooLong);
  if (!validArg(notesArg, text)) return fail(INVALID_ARGS);
  if (text.trim() === "") return fail(AI_CALL_TEXTS.empty);
  const context = await actionContext(orgId, recordId);
  if (!context.ok) return context;
  const read = await readCallNotesState(orgId, kind, recordId);
  if (!read) return fail(NOT_FOUND);
  // review L1: the field part is decided here, never by the browser: for someone AI-05's panel is offered to
  // (canEditRecordHint, the record pages' rule; deals too since owner (737) ב); the apply path's update is judged by RLS again
  const org = await getOrgContextAllowClosed(orgId);
  const withFields = canEditRecordHint(org, read.ownerId);
  const state = withFields ? read : { fields: [], current: {}, stages: [], computedKeys: [] };
  // PRV-05: the record was read for this person; noted like a view of its page (sensitive mode only)
  await logRecordView(orgId, kind, recordId);
  const { today } = await businessToday(orgId);
  const input = callNotesInput(text);
  const result = await runAiAction(orgId, "voice_note", input.text, { system: callNotesSystem(today, state.fields) });
  if (!result.ok) return fail(result.message);
  // owner (739) ב: a proposed date on a rest day moves to the next working day (shown in the proposal)
  const answer = parseCallNotes(result.text, state.fields, today, await calendarOrNull(orgId));
  if (!answer) return fail(AI_CALL_TEXTS.nothing);
  // review L2: the summary's private box starts ticked by AI-03's rule (711) ב: the person reads the record only through a
  // record share or as an absence deputy
  const startsPrivate = await seenThroughShareOrDeputy(context.supabase, orgId, kind, recordId, context.user.id);
  return ok({
    private: startsPrivate,
    withFields,
    summary: answer.summary,
    tasks: answer.tasks,
    proposals: extractionProposals(answer.fields, state.fields, state.current, state.stages, state.computedKeys),
    trimmed: input.trimmed || result.trimmed,
    cut: result.cut,
  });
}

// the business's rest days (CAL-03); a failed read moves nothing (the dates stay as proposed), one redacted line
async function calendarOrNull(orgId: string): Promise<CalendarSettings | null> {
  try {
    return await getCalendarSettings(orgId);
  } catch {
    await serverLog("warn", "ai.call_notes_calendar_failed", { org_id: orgId });
    return null;
  }
}

/**
 * AIX-07: the proposed tasks the person ticked, created with their own session through the ordinary task insert, linked
 * to the record; no owner is sent, so each is the person's (the database's default owner). Every task is checked again:
 * a one-line title (mentions flattened), a type of the closed list, a due date from the business's today up to a year
 * ahead (else none), moved off a rest day to the next working day (owner (739) ב), due at 09:00 like a task form's date.
 * All or nothing.
 */
export async function createCallTasksAction(orgId: string, kind: string, recordId: string, tasks: unknown): Promise<ActionResult<{ created: number }>> {
  if (!validArg(recordKindArg, kind) || !validArg(tasksArg, tasks)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, recordId);
  if (!context.ok) return context;
  const { today, timeZone } = await businessToday(orgId);
  const calendar = await calendarOrNull(orgId);
  const rows: TaskInsert[] = [];
  for (const task of tasks) {
    // review L3: the same one-line cleaning as the proposals (NFKC, control and bidi/format characters dropped, our tags
    // broken, mentions flattened), whatever the browser sent back
    const title = oneLine(plainMentions(task.title), CALL_TASK_TITLE_MAX).replace(/…$/, "").trim();
    if (title === "") return fail(INVALID_ARGS);
    const plain = task.dueDate !== null && isCalendarDate(task.dueDate) ? callTaskDue(task.dueDate, today) : null;
    const day = callTaskWorkingDay(plain, today, calendar).dueDate;
    const row: TaskInsert = {
      organization_id: orgId,
      title: title.slice(0, CALL_TASK_TITLE_MAX),
      task_type: task.type,
      due_at: day ? zonedIso(day, "09:00:00", timeZone) : null,
    };
    row[SUBJECT_COLUMN[kind]] = recordId;
    rows.push(row);
  }
  // RLS: the person writes in the business and reads the record (composite keys keep it inside)
  const { data, error } = await context.supabase.from("tasks").insert(rows).select("id");
  if (error) return fail(dbErrorMessage(error, AI_CALL_TEXTS.tasksFailed));
  revalidatePath(paths.tasks(orgId));
  revalidatePath(recordPage(kind, orgId, recordId));
  return ok({ created: data.length });
}

/**
 * AIX-07: the conversation summary as shown, saved only on the person's press as an AI-03 entry of type 'ai_summary'
 * (first line "סיכום AI", kept by trigger activities_zz_ai_summary; never contact, never activity), its second line
 * "סיכום שיחה:" and `metadata.kind = 'call_summary'`. Written with the person's own session; cleaned like any note,
 * mention tokens flattened; private as the person chose.
 */
export async function saveCallSummaryAction(orgId: string, kind: string, recordId: string, text: string, isPrivate: boolean): Promise<ActionResult<{ id: string }>> {
  if (!validArg(recordKindArg, kind) || !validArg(summaryArg, text) || !validArg(booleanArg, isPrivate)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, recordId);
  if (!context.ok) return context;
  const body = callSummaryNoteBody(plainMentions(sanitizeNote(text)));
  if (body === null) return fail(AI_TEXTS.empty);
  const row: ActivityInsert = { organization_id: orgId, type: "ai_summary", body, is_private: isPrivate, metadata: { kind: CALL_SUMMARY_KIND } };
  row[SUBJECT_COLUMN[kind]] = recordId;
  const { data, error } = await context.supabase.from("activities").insert(row).select("id").single();
  if (error) return fail(dbErrorMessage(error, AI_CALL_TEXTS.summaryFailed));
  revalidatePath(recordPage(kind, orgId, recordId));
  return ok({ id: data.id });
}

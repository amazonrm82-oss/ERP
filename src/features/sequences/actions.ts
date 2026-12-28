"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { SearchPickerResult } from "@/components/ui/search-picker";
import { pickerQuery } from "@/components/ui/search-picker-logic";
import { segmentRecordIds } from "@/features/campaigns/segment-ids-server";
import { getOrgModules } from "@/features/modules/queries";
import { shareSearchHits, subjectFromPick, type SearchRecordsAnswer } from "@/features/share/records";
import { getOrgTerms } from "@/features/terminology/queries";
import { actionContext } from "@/lib/action-context";
import { INVALID_ARGS, optionalTextArg, validArg } from "@/lib/action-args";
import { fail, formValues, ok, type ActionResult, type FormState } from "@/lib/action-result";
import type { Json } from "@/lib/database.types";
import { dbErrorMessage, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";

import { SEQUENCE_ENROLL_CHUNK, SEQUENCE_OBJECTS, sequenceSchema } from "./model";
import { sequencePath, sequencesPath } from "./paths";

function readForm(formData: FormData) {
  let steps: unknown = [];
  try {
    steps = JSON.parse(String(formData.get("steps") ?? "[]"));
  } catch {
    steps = null;
  }
  return sequenceSchema.safeParse({
    name: formData.get("name") ?? "",
    object_type: formData.get("object_type") ?? "",
    stop_on_reply: formData.get("stop_on_reply") === "on",
    stop_on_status: formData.get("stop_on_status") === "on",
    steps,
  });
}

function formFailure(error: z.ZodError, formData: FormData): FormState<{ id: string }> {
  const fieldErrors: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = String(issue.path[0] ?? "steps");
    if (!fieldErrors[key]) fieldErrors[key] = issue.message;
  }
  return { ok: false, message: "יש שדות שצריך לתקן.", fieldErrors, values: formValues(formData) };
}

/** A new draft (CMP-04). Owners, admins and managers of a writable business; the database judges the steps and the plan key. */
export async function createSequenceAction(orgId: string, _prev: FormState<{ id: string }>, formData: FormData): Promise<FormState<{ id: string }>> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const parsed = readForm(formData);
  if (!parsed.success) return formFailure(parsed.error, formData);
  const { data, error } = await context.supabase
    .from("sequences")
    .insert({ organization_id: orgId, ...parsed.data, steps: parsed.data.steps as unknown as Json })
    .select("id")
    .single();
  if (error) return fail(dbErrorMessage(error, "לא הצלחנו לשמור את הרצף. נסו שוב."), { values: formValues(formData) });
  revalidatePath(sequencesPath(orgId));
  return ok({ id: data.id }, "הרצף נשמר כטיוטה.");
}

/** Changes a draft (the record type is fixed once made). */
export async function updateSequenceAction(orgId: string, sequenceId: string, _prev: FormState<{ id: string }>, formData: FormData): Promise<FormState<{ id: string }>> {
  const context = await actionContext(orgId, sequenceId);
  if (!context.ok) return context;
  const parsed = readForm(formData);
  if (!parsed.success) return formFailure(parsed.error, formData);
  const { data, error } = await context.supabase
    .from("sequences")
    .update({ name: parsed.data.name, stop_on_reply: parsed.data.stop_on_reply, stop_on_status: parsed.data.stop_on_status, steps: parsed.data.steps as unknown as Json })
    .eq("organization_id", orgId)
    .eq("id", sequenceId)
    .select("id");
  if (error) return fail(dbErrorMessage(error), { values: formValues(formData) });
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(sequencePath(orgId, sequenceId));
  return ok({ id: sequenceId }, "השינויים נשמרו.");
}

/** Removes a draft (a started sequence is archived, never removed). */
export async function deleteSequenceAction(orgId: string, sequenceId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, sequenceId);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.from("sequences").delete().eq("organization_id", orgId).eq("id", sequenceId).select("id");
  if (error) return fail(dbErrorMessage(error));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(sequencesPath(orgId));
  return ok();
}

/** Start, pause, resume or archive (owners and admins; the database judges the steps again before anything is sent). */
export async function setSequenceStatusAction(orgId: string, sequenceId: string, status: string): Promise<ActionResult> {
  const context = await actionContext(orgId, sequenceId);
  if (!context.ok) return context;
  if (!validArg(z.enum(["active", "paused", "archived"]), status)) return fail(INVALID_ARGS);
  const { error } = await context.supabase.rpc("sequence_set_status", { p_org: orgId, p_sequence: sequenceId, p_status: status });
  if (error) return fail(dbErrorMessage(error));
  revalidatePath(sequencePath(orgId, sequenceId));
  revalidatePath(sequencesPath(orgId));
  return ok();
}

type EnrollAnswer = { added: number; skipped: number };

function readEnroll(raw: unknown): EnrollAnswer {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return { added: typeof r.added === "number" ? r.added : 0, skipped: typeof r.skipped === "number" ? r.skipped : 0 };
}

/**
 * Enrolls a segment's records (owners and admins): the ids are read with the person's own session (as a campaign's
 * recipients), and the database judges each one again, also against the segment itself.
 */
export async function enrollSegmentAction(orgId: string, sequenceId: string, segmentId: string): Promise<ActionResult<EnrollAnswer>> {
  const context = await actionContext(orgId, sequenceId, segmentId);
  if (!context.ok) return context;
  let found;
  try {
    found = await segmentRecordIds(context.supabase, context.user.id, orgId, segmentId);
  } catch {
    return fail("לא הצלחנו לקרוא את הסגמנט. נסו שוב.");
  }
  if ("error" in found) return fail(found.error);
  if (!found.complete) return fail("הסגמנט גדול מ-10,000 רשומות. צמצמו אותו.");
  const total: EnrollAnswer = { added: 0, skipped: 0 };
  for (let i = 0; i < found.ids.length; i += SEQUENCE_ENROLL_CHUNK) {
    const { data, error } = await context.supabase.rpc("sequence_enroll", {
      p_org: orgId,
      p_sequence: sequenceId,
      p_ids: found.ids.slice(i, i + SEQUENCE_ENROLL_CHUNK),
      p_segment: segmentId,
    });
    if (error) return fail(dbErrorMessage(error));
    const answer = readEnroll(data);
    total.added += answer.added;
    total.skipped += answer.skipped;
  }
  revalidatePath(sequencePath(orgId, sequenceId));
  return ok(total, `נרשמו ${total.added.toLocaleString("he-IL")} רשומות.`);
}

/** Enrolls one record picked by hand (owners and admins). */
export async function enrollRecordAction(orgId: string, sequenceId: string, picked: string): Promise<ActionResult<EnrollAnswer>> {
  const subject = subjectFromPick(picked);
  if (!subject || !(SEQUENCE_OBJECTS as readonly string[]).includes(subject.kind)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, sequenceId, subject.id);
  if (!context.ok) return context;
  const { data, error } = await context.supabase.rpc("sequence_enroll", { p_org: orgId, p_sequence: sequenceId, p_ids: [subject.id], p_segment: null });
  if (error) return fail(dbErrorMessage(error));
  const answer = readEnroll(data);
  revalidatePath(sequencePath(orgId, sequenceId));
  return answer.added > 0 ? ok(answer, "הרשומה נרשמה לרצף.") : fail("הרשומה לא נרשמה: היא כבר ברצף, הומרה, או שאין לכם גישה אליה.");
}

/** Stops one enrollment by hand; its waiting message is refused. */
export async function unenrollAction(orgId: string, sequenceId: string, enrollmentId: string): Promise<ActionResult> {
  const context = await actionContext(orgId, sequenceId, enrollmentId);
  if (!context.ok) return context;
  const { error } = await context.supabase.rpc("sequence_unenroll", { p_org: orgId, p_enrollment: enrollmentId });
  if (error) return fail(dbErrorMessage(error));
  revalidatePath(sequencePath(orgId, sequenceId));
  return ok();
}

const SEARCH_FAILED = "החיפוש נכשל. נסו שוב.";

/** The hand enrollment's picker: the global search with the person's session, records of the sequence's type only. */
export async function searchSequenceRecordsAction(orgId: string, objectType: string, query: string): Promise<SearchPickerResult> {
  if (!(SEQUENCE_OBJECTS as readonly string[]).includes(objectType)) return { hits: [] };
  if (!validArg(optionalTextArg(100), query) || typeof query !== "string") return { hits: [] };
  const term = pickerQuery(query);
  if (term === null) return { hits: [] };
  const context = await actionContext(orgId);
  if (!context.ok) return { error: context.message };
  const { data, error } = await context.supabase.rpc("search_records", { p_org: orgId, p_query: term, p_limit: 8 });
  if (error) return { error: SEARCH_FAILED };
  const [modules, terms] = await Promise.all([getOrgModules(orgId), getOrgTerms(orgId)]);
  const hits = shareSearchHits(data as SearchRecordsAnswer, modules, terms).filter((hit) => hit.id.startsWith(`${objectType}:`));
  return { hits };
}

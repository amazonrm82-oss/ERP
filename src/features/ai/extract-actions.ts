"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { SUBJECT_COLUMN } from "@/features/activities/schema";
import { listFieldDefinitions } from "@/features/custom-fields/queries";
import { customValuesForUpdate } from "@/features/custom-fields/settings";
import { inputName } from "@/features/custom-fields/types";
import { parseCustomFields } from "@/features/custom-fields/values";
import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { actionContext } from "@/lib/action-context";
import { fail, ok, type ActionResult } from "@/lib/action-result";
import type { Json } from "@/lib/database.types";
import { dbErrorMessage, NOT_FOUND, NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { parseMoneyToAgorot } from "@/lib/format";
import { recordPage } from "@/lib/record-types";
import { logRecordView } from "@/features/record-views/log-server";

import {
  AI_EXTRACT_KINDS,
  AI_EXTRACT_TEXTS,
  EXTRACT_NOTE_TYPES,
  builtInExtractKeys,
  checkExtractedValue,
  CUSTOM_PREFIX,
  extractInput,
  extractionProposals,
  extractSystem,
  parseExtraction,
  STAGE_FIELD_KEY,
  type AiExtractKind,
  type ExtractProposal,
} from "./extract-ai";
import { recordEditAllowed } from "./edit-right-server";
import { readExtractState, type ExtractState } from "./extract-server";
import { runAiAction } from "./run-server";

const extractKindArg = z.enum(AI_EXTRACT_KINDS);
const sourceArg = z.union([
  z.object({ text: z.string().max(20_000) }).strict(),
  z.object({ noteId: z.string().uuid() }).strict(),
]);
const valuesArg = z.record(z.string().max(80), z.string().max(2000));

export type ExtractAnswer = { proposals: ExtractProposal[]; trimmed: boolean };

/**
 * The record read for an extraction, only for someone the database says may edit it now (public.record_edit_allowed,
 * migration _heb_ai_completions.sql: the record's update policies with the PRM-03 custom role, the PRM-04 pipeline rule and
 * REC-12 edit shares; owner (737) ב for deals), so no credit is spent on a record the update would refuse. The update itself
 * is judged by RLS again.
 */
async function editableState(orgId: string, kind: AiExtractKind, recordId: string): Promise<ExtractState | null> {
  const state = await readExtractState(orgId, kind, recordId);
  if (!state) return null;
  // a failed read refuses (fail closed); nothing is spent
  return (await recordEditAllowed(orgId, kind, recordId)) ? state : null;
}

/**
 * AI-05: values for the lead's, contact's or deal's fields proposed from a pasted message or one of its notes. The model's answer
 * is read defensively (JSON checked by zod against the record's allowed fields, every value by its field's rule); only
 * proposals that differ from what the record holds come back. Nothing is saved here.
 */
export async function extractFieldsAction(orgId: string, kind: string, recordId: string, source: unknown): Promise<ActionResult<ExtractAnswer>> {
  if (!validArg(extractKindArg, kind) || !validArg(sourceArg, source)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, recordId, ..."noteId" in source ? [source.noteId] : []);
  if (!context.ok) return context;

  let text: string;
  if ("noteId" in source) {
    // the note is read again with the person's session, on this record only; someone else's private note is not offered
    const { data, error } = await context.supabase
      .from("activities")
      .select("body, is_private, created_by")
      .eq("organization_id", orgId)
      .eq(SUBJECT_COLUMN[kind], recordId)
      .eq("id", source.noteId)
      // review L9: only the kinds the panel offers
      .in("type", [...EXTRACT_NOTE_TYPES])
      .maybeSingle();
    if (error) return fail(dbErrorMessage(error));
    if (!data || (data.is_private && data.created_by !== context.user.id)) return fail(NOT_FOUND);
    text = data.body ?? "";
  } else {
    text = source.text;
  }
  if (text.trim() === "") return fail(AI_EXTRACT_TEXTS.emptySource);

  const state = await editableState(orgId, kind, recordId);
  if (!state) return fail(NOT_FOUND_OR_FORBIDDEN);
  // PRV-05 (review L4): the record was read for this person; noted like a view of its page (sensitive mode only)
  await logRecordView(orgId, kind, recordId);
  // review M1: the source is cut to its newest part before it is wrapped
  const input = extractInput(text);
  const result = await runAiAction(orgId, "extract_fields", input.text, { system: extractSystem(state.fields) });
  if (!result.ok) return fail(result.message);
  const proposals = extractionProposals(parseExtraction(result.text, state.fields), state.fields, state.current, state.stages, state.computedKeys);
  return ok({ proposals, trimmed: input.trimmed || result.trimmed });
}

/**
 * AI-05: saves the proposals the person ticked, through the record's ordinary update with the person's session. Every
 * value is checked again on the server against the record's allowed fields: built-in fields by the forms' rules, custom
 * fields by the forms' parser, sent as {"$merge": ...} (FXD-04). Only non-empty values are written, so nothing is cleared.
 * A deal's amount is written as amount_agorot; its stage is never written here (the panel moves it through
 * moveRecordAction, so required fields, the loss reason and the close window hold).
 */
export async function applyExtractedFieldsAction(orgId: string, kind: string, recordId: string, values: unknown): Promise<ActionResult> {
  if (!validArg(extractKindArg, kind) || !validArg(valuesArg, values)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId, recordId);
  if (!context.ok) return context;
  const state = await editableState(orgId, kind, recordId);
  if (!state) return fail(NOT_FOUND_OR_FORBIDDEN);

  const byKey = new Map(state.fields.map((f) => [f.key, f]));
  const builtIns = new Set(builtInExtractKeys(kind));
  const patch: Record<string, string | number> = {};
  const custom = new FormData();
  const customKeys: string[] = [];
  for (const [key, raw] of Object.entries(values)) {
    if (key === STAGE_FIELD_KEY) return fail(INVALID_ARGS);
    const field = byKey.get(key);
    const checked = field ? checkExtractedValue(field, raw) : null;
    if (!field || checked === null) return fail(AI_EXTRACT_TEXTS.invalidValue(field?.label ?? key));
    if (builtIns.has(key)) {
      if (kind === "deal" && key === "amount") {
        const agorot = parseMoneyToAgorot(checked);
        if (agorot === null) return fail(AI_EXTRACT_TEXTS.invalidValue(field.label));
        patch.amount_agorot = agorot;
      } else patch[key] = checked;
    } else if (key.startsWith(CUSTOM_PREFIX)) {
      const customKey = key.slice(CUSTOM_PREFIX.length);
      custom.set(inputName(customKey), checked);
      customKeys.push(customKey);
    }
  }
  if (Object.keys(patch).length === 0 && customKeys.length === 0) return fail(AI_EXTRACT_TEXTS.nothingPicked);

  let customPatch: { custom_fields?: Json } = {};
  if (customKeys.length > 0) {
    const definitions = (await listFieldDefinitions(orgId, kind)).filter((d) => customKeys.includes(d.key));
    const parsed = parseCustomFields(definitions, custom);
    const firstError = Object.values(parsed.errors)[0];
    if (firstError) return fail(firstError);
    customPatch = { custom_fields: { $merge: customValuesForUpdate(definitions, parsed.values) } };
  }

  const update = { ...patch, ...customPatch };
  const table = kind === "lead" ? "leads" : kind === "contact" ? "contacts" : "deals";
  const { data, error } = await context.supabase.from(table).update(update).eq("organization_id", orgId).eq("id", recordId).is("deleted_at", null).select("id");
  if (error) return fail(dbErrorMessage(error, AI_EXTRACT_TEXTS.saveFailed));
  if (data.length === 0) return fail(NOT_FOUND_OR_FORBIDDEN);
  revalidatePath(recordPage(kind, orgId, recordId));
  return { ok: true, message: AI_EXTRACT_TEXTS.saved };
}

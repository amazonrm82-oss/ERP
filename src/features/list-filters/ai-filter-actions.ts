"use server";

import { z } from "zod";

import { runAiAction } from "@/features/ai/run-server";
import { getPipeline } from "@/features/deals/queries";
import { getListColumns } from "@/features/list-columns/queries";
import { getOrgContext } from "@/features/shell/queries";
import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { actionContext } from "@/lib/action-context";
import { fail, ok, type ActionResult } from "@/lib/action-result";
import { zoneDate } from "@/lib/format";

import { aiFilterInput, aiFilterSendableFields, aiFilterSystem, parseAiFilter } from "./ai-filter";
import { AI_FILTER_OBJECTS, AI_FILTER_SENTENCE_MAX, AI_FILTER_TEXTS, type AiFilterObject } from "./ai-filter-objects";
import type { FilterTree } from "./model";
import { prepareListFilter } from "./prepare";

const sentenceArg = z.string().max(AI_FILTER_SENTENCE_MAX * 4);
const objectArg = z.enum(AI_FILTER_OBJECTS);
const pipelineArg = z.string().uuid().nullish();

export type AiFilterResult = { tree: FilterTree; dropped: number; trimmed: boolean; cut: boolean };

/**
 * AI-07: a sentence turned into the list's advanced filter. The list's fields are built again here on the server, with
 * the person's own session, exactly as the list page builds them (prepareListFilter); the browser sends only the
 * object, the sentence and (on the deals table) the pipeline on screen. The model gets the fields as refs (no record),
 * runs through runAiAction (AI on, its subprocessor in force, a credit and the hourly limit are judged there; a viewer is
 * refused a credit), and its answer is read strictly against what went. Only the tree comes back: nothing is applied,
 * the person sees it in the panel, may change it, and applies it; the list checks it again then.
 */
export async function aiFilterFromSentenceAction(orgId: string, object: AiFilterObject, sentence: string, pipelineId?: string | null): Promise<ActionResult<AiFilterResult>> {
  if (!validArg(objectArg, object) || !validArg(sentenceArg, sentence) || !validArg(pipelineArg, pipelineId)) return fail(INVALID_ARGS);
  const text = sentence.trim();
  if (text === "") return fail(AI_FILTER_TEXTS.empty);
  if (text.length > AI_FILTER_SENTENCE_MAX) return fail(AI_FILTER_TEXTS.tooLong);
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const org = await getOrgContext(orgId);
  if (org.role === "viewer") return fail(AI_FILTER_TEXTS.notOffered);

  const [columns, pipeline] = await Promise.all([getListColumns(orgId, object), object === "deal" ? getPipeline(orgId, pipelineId ?? null) : null]);
  const prepared = await prepareListFilter(orgId, object, "", context.user.id, columns.fields, pipeline ? { stages: pipeline.stages } : {});
  const memberFields = new Set<string>(prepared.fields.filter((f) => f.kind === "user").map((f) => f.key));
  // a custom field of type "user" lists the business's staff as its choices
  for (const field of columns.fields) if (field.type === "user") memberFields.add(`cf:${field.key}`);
  // CON-05: a contact's primary company lists the business's companies: records, never sent to the model
  const recordFields = new Set<string>(object === "contact" ? ["primary_company"] : []);

  // a sensitive custom field (privacy_class 'sensitive') and medical labels never go to the model
  const sensitiveKeys = new Set(columns.fields.filter((field) => field.privacyClass === "sensitive").map((field) => `cf:${field.key}`));
  const sendable = aiFilterSendableFields(prepared.fields, sensitiveKeys);
  const input = aiFilterInput(text, sendable, { memberFields, recordFields }, zoneDate(new Date(), org.org.timeZone));
  const result = await runAiAction(orgId, "list_filter", input.text, { system: aiFilterSystem(), maxTokens: 1500 });
  if (!result.ok) return fail(result.message);
  const answer = parseAiFilter(result.text, input.catalog);
  if (typeof answer === "string") return fail(AI_FILTER_TEXTS.noFilter);
  return ok({ ...answer, trimmed: result.trimmed, cut: result.cut });
}

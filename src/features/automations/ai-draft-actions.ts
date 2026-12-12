"use server";

import { z } from "zod";

import { runAiAction } from "@/features/ai/run-server";
import { canManageAutomations } from "@/features/permissions/keys";
import { getMyPermissions } from "@/features/permissions/queries";
import { getOrgContext } from "@/features/shell/queries";
import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { actionContext } from "@/lib/action-context";
import { fail, ok, type ActionResult } from "@/lib/action-result";
import { dbErrorMessage } from "@/lib/errors";

import { AIX04_SENTENCE_MAX, AIX04_TEXTS, automationDraftInput, automationDraftSystem, parseAutomationDraft, type AutomationDraft } from "./ai-draft";
import { readLookups } from "./queries";

const sentenceArg = z.string().max(AIX04_SENTENCE_MAX * 4);

export type AutomationDraftAnswer = AutomationDraft & { trimmed: boolean; cut: boolean };

/**
 * AIX-04: a draft rule from one sentence, for a person who may manage automations in a writable business (the page's own
 * rule). The sentence and the business's lists go to the model through runAiAction with the person's own session (AI on,
 * its subprocessor in force, a credit and the hourly limit are judged there); the answer is read by parseAutomationDraft
 * against the lists that went. Only the draft comes back: nothing is saved here, and the builder saves it switched off.
 */
export async function draftAutomationFromSentenceAction(orgId: string, sentence: string): Promise<ActionResult<AutomationDraftAnswer>> {
  if (!validArg(sentenceArg, sentence)) return fail(INVALID_ARGS);
  const text = sentence.trim();
  if (text === "") return fail(AIX04_TEXTS.empty);
  if (text.length > AIX04_SENTENCE_MAX) return fail(AIX04_TEXTS.tooLong);
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const [org, granted] = await Promise.all([getOrgContext(orgId), getMyPermissions(orgId)]);
  if (!org.canWrite || !canManageAutomations(org.role, granted)) return fail(AIX04_TEXTS.notOffered);
  const lookups = await readLookups(orgId);
  if (lookups.error) return fail(dbErrorMessage(lookups.error));

  const input = automationDraftInput(text, lookups.data);
  const result = await runAiAction(orgId, "automation_draft", input.text, { system: automationDraftSystem(), maxTokens: 4000 });
  if (!result.ok) return fail(result.message);
  const draft = parseAutomationDraft(result.text, lookups.data, input.catalog, context.user.id);
  if (typeof draft === "string") return fail(draft);
  return ok({ ...draft, trimmed: result.trimmed, cut: result.cut });
}

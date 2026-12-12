"use server";

import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { actionContext } from "@/lib/action-context";
import { fail, ok, type ActionResult } from "@/lib/action-result";

import { AI_IMPORT_TEXTS, importInput, importSuggestArg, importSystem, parseImportAnswer, type ImportAiColumn } from "./import-ai";
import { runAiAction } from "./run-server";

/**
 * AIX-02: a column mapping and fixes for a messy import file. One AI action (import_suggest) with the header row and at
 * most 20 sample rows, cells cut, the columns the person marked sensitive left out; the answer is read defensively
 * (only fields the wizard offers, only fixes from the closed list). Nothing is imported or changed here: the wizard
 * shows the suggestion, and the person approves or edits it before the usual preview and duplicate check.
 */
export async function suggestImportAction(orgId: string, request: unknown): Promise<ActionResult<{ columns: ImportAiColumn[] }>> {
  if (!validArg(importSuggestArg, request)) return fail(INVALID_ARGS);
  if (request.sensitive.length >= request.headers.length && request.headers.every((_, i) => request.sensitive.includes(i))) {
    return fail(AI_IMPORT_TEXTS.allSensitive);
  }
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const result = await runAiAction(orgId, "import_suggest", importInput(request), { system: importSystem(request.targets), maxTokens: 3000 });
  if (!result.ok) return fail(result.message);
  return ok({ columns: parseImportAnswer(result.text, request) });
}

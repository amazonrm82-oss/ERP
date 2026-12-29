"use server";

import { listFieldDefinitions } from "@/features/custom-fields/queries";
import { canEditCatalog, canImportWith } from "@/features/permissions/keys";
import { getMyPermissions } from "@/features/permissions/queries";
import { getOrgContext } from "@/features/shell/queries";
import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { actionContext } from "@/lib/action-context";
import { fail, ok, type ActionResult } from "@/lib/action-result";

import { AI_IMPORT_TEXTS, importFieldOwner, importInput, importSafeRequest, importSuggestArg, importSystem, parseImportAnswer, type ImportAiColumn } from "./import-ai";
import { runAiAction } from "./run-server";

/**
 * AIX-02: a column mapping and fixes for a messy import file. Only for a person who may import (the import page's rule,
 * review L4), before any credit is taken. One AI action (import_suggest) with the header row and at most 20 sample
 * rows, cells cut; never a column the person marked sensitive, nor (review M2, judged here again whatever the screen
 * sent) a column whose header names something medical or that is mapped to a custom field marked sensitive. The answer
 * is read defensively (only fields the wizard offers, only fixes from the closed list). Nothing is imported or changed.
 */
export async function suggestImportAction(orgId: string, request: unknown): Promise<ActionResult<{ columns: ImportAiColumn[] }>> {
  if (!validArg(importSuggestArg, request)) return fail(INVALID_ARGS);
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const [org, granted] = await Promise.all([getOrgContext(orgId), getMyPermissions(orgId)]);
  if (!org.canWrite || !canImportWith(org.role, granted)) return fail(AI_IMPORT_TEXTS.notAllowed);
  // delta review 5: products also need the catalog right, as the import page asks
  if (request.entity === "product" && !canEditCatalog(org.role, granted)) return fail(AI_IMPORT_TEXTS.notAllowed);

  // owner (1038) א: product fields too, so a product field marked sensitive is never sent and never offered
  const owner = importFieldOwner(request.entity);
  const definitions = owner ? await listFieldDefinitions(orgId, owner, { includeInactive: true }) : [];
  const sensitive = definitions.filter((d) => d.privacyClass === "sensitive").map((d) => ({ key: `cf:${d.key}`, label: d.label }));
  const safe = importSafeRequest(request, sensitive);
  if (safe.headers.every((_, i) => safe.sensitive.includes(i))) return fail(AI_IMPORT_TEXTS.allSensitive);
  if (safe.targets.length === 0) return fail(AI_IMPORT_TEXTS.none);

  const result = await runAiAction(orgId, "import_suggest", importInput(safe), { system: importSystem(safe.targets), maxTokens: 3000 });
  if (!result.ok) return fail(result.message);
  return ok({ columns: parseImportAnswer(result.text, safe) });
}

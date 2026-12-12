"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { isAdminRole } from "@/features/settings/permissions";
import { getOrgContext } from "@/features/shell/queries";
import { INVALID_ARGS, validArg } from "@/lib/action-args";
import { actionContext } from "@/lib/action-context";
import { fail, ok, type ActionResult } from "@/lib/action-result";
import { paths } from "@/lib/paths";

import { runAiAction } from "./run-server";
import {
  AI_SETUP_TEXTS,
  cleanSetupProposalReport,
  parseSetupAnswer,
  parseSetupAnswerReport,
  SETUP_MAX,
  setupInput,
  setupProposalArg,
  setupProposalIsEmpty,
  setupSystem,
  type SetupDropped,
  type SetupProposal,
} from "./setup-ai";
import { applySetupProposal, describeSetupResult, readSetupContext, takenWithTemplate } from "./setup-server";

const descriptionArg = z.string().max(SETUP_MAX.description * 2);

// AIX-01: the setup is for owners and admins of a writable business (as the wizard); the database decides again
async function adminContext(orgId: string) {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const org = await getOrgContext(orgId);
  if (!isAdminRole(org.role) || !org.canWrite) return fail(AI_SETUP_TEXTS.adminsOnly);
  return context;
}

/**
 * AIX-01: a setup proposal from the owner's or admin's description of the business. One AI action (setup_suggest) with
 * the description in its own data block; the answer is read defensively (cleanSetupProposal: closed lists, capped names,
 * nothing medical, nothing the business or the chosen template already has). Nothing is created here.
 */
export async function suggestSetupAction(orgId: string, description: unknown): Promise<ActionResult<{ proposal: SetupProposal; empty: boolean; dropped: SetupDropped[] }>> {
  if (!validArg(descriptionArg, description)) return fail(INVALID_ARGS);
  if (description.trim().length < 10) return fail(AI_SETUP_TEXTS.emptyDescription);
  const context = await adminContext(orgId);
  if (!context.ok) return context;

  const { templates, taken, previews } = await readSetupContext(orgId);
  const result = await runAiAction(orgId, "setup_suggest", setupInput(description), { system: setupSystem(templates, taken), maxTokens: 4000 });
  if (!result.ok) return fail(result.message);
  // first the template the model picked, then its extras judged against what that template adds
  const first = parseSetupAnswer(result.text, templates, taken);
  const { proposal, dropped } = parseSetupAnswerReport(result.text, templates, takenWithTemplate(taken, previews, first.template));
  return ok({ proposal, empty: setupProposalIsEmpty(proposal), dropped });
}

/**
 * AIX-01: creates what the person approved (the proposal as edited on the screen, judged again by the same rules)
 * with their own session. Automations are created switched off and message templates as switched-off drafts; a plan
 * limit or a full list leaves an item out and the answer names it.
 */
export async function applySetupAction(orgId: string, proposal: unknown): Promise<ActionResult> {
  if (!validArg(setupProposalArg, proposal)) return fail(INVALID_ARGS);
  const context = await adminContext(orgId);
  if (!context.ok) return context;
  const { templates, taken } = await readSetupContext(orgId);
  // the template's own additions are judged by the database; the extras against what exists now (again after it)
  // review L3: what the rules leave out of the person's approved copy is named in the answer, never dropped silently
  const { proposal: clean, dropped } = cleanSetupProposalReport(proposal, templates, taken);
  if (setupProposalIsEmpty(clean)) {
    return fail(dropped.length > 0 ? `${AI_SETUP_TEXTS.nothingPicked} ${droppedText(dropped)}` : AI_SETUP_TEXTS.nothingPicked);
  }
  const applied = await applySetupProposal(context.supabase, orgId, clean);
  if (!applied.ok) return fail(applied.message);
  // the lists show on many pages (settings, boards, forms, the record cards)
  revalidatePath(paths.org(orgId), "layout");
  const message = describeSetupResult(applied.result);
  return { ok: true, message: dropped.length > 0 ? `${message} ${droppedText(dropped)}` : message };
}

function droppedText(dropped: SetupDropped[]): string {
  return AI_SETUP_TEXTS.dropped(dropped.map((d) => `${d.item} (${d.reason})`).join("; "));
}

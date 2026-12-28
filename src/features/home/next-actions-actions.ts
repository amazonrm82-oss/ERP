"use server";

import { runAiAction } from "@/features/ai/run-server";
import { getOrgContext } from "@/features/shell/queries";
import { actionContext } from "@/lib/action-context";
import { fail, ok, type ActionResult } from "@/lib/action-result";

import { NEXT_ACTIONS_AI_SYSTEM, NEXT_ACTIONS_AI_TEXTS, nextActionsAiInput, parseNextActionsOrder } from "./next-actions-ai";
import { loadNextActions } from "./next-actions-server";

/**
 * AIX-03 (wave 4 part): the "מה הלאה" list ordered by the model. The list is built again here with the person's own
 * session (loadNextActions), never taken from the browser; runAiAction judges AI on and open, the credit and the hourly
 * limit. The answer is only an order of the keys of that list: any other answer keeps the rule order, and nothing is saved.
 */
export async function orderNextActionsWithAiAction(orgId: string): Promise<ActionResult<{ keys: string[] }>> {
  const context = await actionContext(orgId);
  if (!context.ok) return context;
  const org = await getOrgContext(orgId);
  if (org.role === "viewer") return fail(NEXT_ACTIONS_AI_TEXTS.notOffered);
  const next = await loadNextActions(orgId, context.user.id, org.org.timeZone);
  if (next.actions.length < 2) return fail(NEXT_ACTIONS_AI_TEXTS.nothing);
  const result = await runAiAction(orgId, "next_actions", nextActionsAiInput(next.actions), { system: NEXT_ACTIONS_AI_SYSTEM, maxTokens: 100 });
  if (!result.ok) return fail(result.message);
  const order = parseNextActionsOrder(result.text, next.actions.length);
  if (!order) return fail(NEXT_ACTIONS_AI_TEXTS.noOrder);
  return ok({ keys: order.map((index) => next.actions[index].key) });
}

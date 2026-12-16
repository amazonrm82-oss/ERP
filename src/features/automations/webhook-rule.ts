// AUT-09 review: a rule that holds a "call webhook" step is changed only by owners and admins; anyone else who may manage
// automations (a PRM-01 grantee) may rename it or take webhook steps out. The builder always sends the whole rule, rebuilt
// from the form, so a grantee's save is judged here against the stored rule rebuilt through the very same path
// (fromDbRule -> the builder's state -> rulePayload -> ruleSchema) and only what the grantee may change is written: the
// name, and the STORED steps with the removed webhook steps taken out (never rebuilt JSON, which may differ from what an
// admin or a template stored and would then be refused by the database).

import { rulePayload, stateFromInitial } from "./builder-drafts";
import { sameJson, type BuilderInitial } from "./convert";
import { ruleSchema, type Rule } from "./schema";

export const isCallWebhookStep = (step: unknown): boolean =>
  !!step && typeof step === "object" && (step as Record<string, unknown>).type === "call_webhook";

/** The form the builder would send, unchanged, for a stored rule (null when it cannot be rebuilt). */
export function storedRuleForm(initial: BuilderInitial | null): Rule | null {
  if (!initial) return null;
  const parsed = ruleSchema.safeParse(rulePayload(stateFromInitial(initial)));
  return parsed.success ? parsed.data : null;
}

export type GranteeSave = { kind: "name"; name: string } | { kind: "remove"; name: string; actions: unknown[] } | { kind: "refused" };

/**
 * What a grantee's save of a rule holding a webhook step may write: only the name, or the name and the stored steps without
 * the webhook steps the form took out; anything else is refused. `storedActions` are the rule's steps as stored; the
 * rebuilt form must have one step per stored step for a removal to be mapped back.
 */
export function granteeWebhookSave(stored: Rule | null, form: Rule, storedActions: readonly unknown[]): GranteeSave {
  if (!stored) return { kind: "refused" };
  const rest = (rule: Rule) => {
    const copy: Record<string, unknown> = { ...rule };
    delete copy.name;
    delete copy.actions;
    return copy;
  };
  if (!sameJson(rest(stored), rest(form))) return { kind: "refused" };
  if (sameJson(stored.actions, form.actions)) return { kind: "name", name: form.name };
  if (stored.actions.length !== storedActions.length) return { kind: "refused" };
  const removed = new Set<number>();
  let j = 0;
  for (let i = 0; i < stored.actions.length; i += 1) {
    if (j < form.actions.length && sameJson(stored.actions[i], form.actions[j])) {
      j += 1;
    } else if (isCallWebhookStep(stored.actions[i]) && isCallWebhookStep(storedActions[i])) {
      removed.add(i);
    } else {
      return { kind: "refused" };
    }
  }
  if (j !== form.actions.length || removed.size === 0) return { kind: "refused" };
  return { kind: "remove", name: form.name, actions: storedActions.filter((_, i) => !removed.has(i)) };
}

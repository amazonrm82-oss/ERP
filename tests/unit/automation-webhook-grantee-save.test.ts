// AUT-09 review: a grantee's save of a rule that holds a "call webhook" step. The builder sends the whole rule rebuilt from
// its form, so the server rebuilds the STORED rule through the same path (fromDbRule -> the builder's state -> rulePayload ->
// ruleSchema) and writes only the name, or the stored steps without the webhook steps the form took out (never rebuilt
// JSON: a template-shaped rule may carry keys the builder drops, and the database compares the exact JSON).
import { describe, expect, it } from "vitest";

import { rulePayload, stateFromInitial } from "@/features/automations/builder-drafts";
import { fromDbRule, sameJson, toDbRule } from "@/features/automations/convert";
import type { Lookups } from "@/features/automations/queries";
import { ruleSchema, type Rule } from "@/features/automations/schema";
import { granteeWebhookSave, storedRuleForm } from "@/features/automations/webhook-rule";

const hook = "11111111-1111-4111-8111-111111111111";
const base: Lookups = { statuses: [], sources: [], tags: [], pipelines: [], members: [], teams: [], reasons: [], fields: {}, webhooks: [{ id: hook, name: "יעד", isActive: true }] };
const step = { type: "call_webhook", webhook_id: hook };

// stored shapes: as the builder saved them, and as a template stored them (keys the builder does not keep, another order)
const FIXTURES = {
  builder: {
    name: "שליחה ל-webhook",
    entity: "lead",
    triggerType: "created",
    triggerConfig: {},
    conditions: [{ field: "owner_id", op: "empty" }],
    actions: [{ type: "notify", to: "owner", title: "ליד חדש" }, step],
  },
  template: {
    name: "תבנית",
    entity: "lead",
    triggerType: "created",
    triggerConfig: {},
    // a condition the builder does not show: dropped from the rebuilt form, so only the name (or the stored steps) is written
    conditions: [{ field: "email", op: "not_empty" }],
    actions: [{ title: "ליד מתבנית", type: "notify", to: "owner", template_note: "מפתח של תבנית" }, step, { type: "notify", to: "owner", title: "אחרי" }],
  },
} as const;

const formOf = (stored: (typeof FIXTURES)[keyof typeof FIXTURES]) => {
  const initial = fromDbRule(stored as never, { fields: {} });
  const form = storedRuleForm(initial);
  if (!form) throw new Error("the stored rule did not rebuild");
  return form;
};
const clone = (rule: Rule): Rule => ruleSchema.parse(JSON.parse(JSON.stringify(rule)));

describe("AUT-09 review: a grantee's save of a rule holding a webhook step", () => {
  for (const [label, stored] of Object.entries(FIXTURES)) {
    it(`round-trips the ${label} shape: an unchanged form is the stored form, renamed = the name only`, () => {
      const form = formOf(stored);
      // the builder's own path gives the same form a second time (the page and the action rebuild alike)
      expect(sameJson(ruleSchema.parse(rulePayload(stateFromInitial(fromDbRule(stored as never, { fields: {} })))), form)).toBe(true);
      expect(granteeWebhookSave(form, clone(form), stored.actions)).toEqual({ kind: "name", name: stored.name });
      const renamed = { ...clone(form), name: "שם חדש" };
      expect(granteeWebhookSave(form, renamed, stored.actions)).toEqual({ kind: "name", name: "שם חדש" });
    });

    it(`the ${label} shape: taking the webhook step out writes the STORED steps without it`, () => {
      const form = formOf(stored);
      const removed = { ...clone(form), actions: form.actions.filter((a) => (a as Record<string, unknown>).type !== "call_webhook") };
      const save = granteeWebhookSave(form, removed, stored.actions);
      expect(save).toEqual({ kind: "remove", name: stored.name, actions: stored.actions.filter((a) => a.type !== "call_webhook") });
    });

    it(`the ${label} shape: any other change is refused`, () => {
      const form = formOf(stored);
      const added = { ...clone(form), actions: [...form.actions, { type: "notify", to: "owner", title: "עוד" }] } as Rule;
      expect(granteeWebhookSave(form, added, stored.actions)).toEqual({ kind: "refused" });
      const otherTrigger = { ...clone(form), trigger: "lead:status" } as Rule;
      expect(granteeWebhookSave(form, otherTrigger, stored.actions)).toEqual({ kind: "refused" });
      const otherConditions = { ...clone(form), conditions: [{ key: "no_owner" }, { key: "tag", value: "x" }] } as unknown as Rule;
      expect(granteeWebhookSave(form, otherConditions, stored.actions)).toEqual({ kind: "refused" });
      const reordered = { ...clone(form), actions: [...form.actions].reverse() };
      expect(granteeWebhookSave(form, reordered, stored.actions)).toEqual({ kind: "refused" });
      expect(granteeWebhookSave(null, clone(form), stored.actions)).toEqual({ kind: "refused" });
    });
  }

  it("the template shape is why the stored JSON is written: rebuilt JSON drops its extra key", () => {
    const rebuilt = toDbRule(formOf(FIXTURES.template), { ...base, ruleAdmin: true, callWebhook: true });
    if (typeof rebuilt === "string") throw new Error(rebuilt);
    expect(sameJson(rebuilt.actions, FIXTURES.template.actions)).toBe(false);
    // the builder's shape rebuilds exactly
    const plain = toDbRule(formOf(FIXTURES.builder), { ...base, ruleAdmin: true, callWebhook: true });
    if (typeof plain === "string") throw new Error(plain);
    expect(sameJson(plain.actions, FIXTURES.builder.actions)).toBe(true);
    expect(sameJson(plain.conditions, FIXTURES.builder.conditions)).toBe(true);
  });
});

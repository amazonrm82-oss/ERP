// AUT-09 (owner (779) א): the "call webhook" step in the builder: offered and saved only with api_access to owners and
// admins, naming a live destination of the business; a step the rule already holds is kept; the visual tree keeps it; every
// error the engine raises reads in Hebrew.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { CALL_WEBHOOK_GONE, CALL_WEBHOOK_NOT_ALLOWED, CALL_WEBHOOK_RULE_LOCKED, fromDbRule, onlyWebhookStepsRemoved, sameJson, toDbRule } from "@/features/automations/convert";
import { actionOffered, actionsFor, ACTION_LABELS } from "@/features/automations/definitions";
import { describeRule, STEP_ERRORS } from "@/features/automations/describe";
import { flattenFlow, parseFlow, storedFlowKind } from "@/features/automations/flow-tree";
import type { Lookups } from "@/features/automations/queries";
import { ruleSchema } from "@/features/automations/schema";
import { planHintMessage } from "@/lib/errors";

const dir = join(__dirname, "..", "..", "supabase", "migrations");
const file = readdirSync(dir).find((f) => f.endsWith("_automation_call_webhook.sql"));
const migration = readFileSync(join(dir, file ?? "missing"), "utf8");

const id = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const webhooks = [
  { id: id(1), name: "מערכת הנהלת חשבונות", isActive: true },
  { id: id(2), name: "כבוי", isActive: false },
];
const base: Lookups = { statuses: [], sources: [], tags: [], pipelines: [], members: [], teams: [], reasons: [], fields: {}, webhooks };
const parse = (actions: Array<Record<string, string>>) => ruleSchema.parse({ name: "כלל", trigger: "lead:created", conditions: [], actions });

describe("AUT-09: the call_webhook step", () => {
  it("is on every record type, offered only with api_access to owners and admins", () => {
    expect(ACTION_LABELS.call_webhook).toBe("שליחה ל-webhook");
    for (const entity of ["lead", "contact", "company", "deal", "task"] as const) expect(actionsFor(entity)).toContain("call_webhook");
    expect(actionOffered("call_webhook", {})).toBe(false);
    expect(actionOffered("call_webhook", { callWebhook: true })).toBe(true);
    // a saved rule keeps its own step
    expect(actionOffered("call_webhook", {}, "call_webhook")).toBe(true);
  });

  it("stores {type, webhook_id}: a live destination of the business, by whoever may add it", () => {
    const allowed = { ...base, callWebhook: true };
    const rule = toDbRule(parse([{ type: "call_webhook", webhook_id: id(1) }]), allowed);
    if (typeof rule === "string") throw new Error(rule);
    expect(rule.actions).toEqual([{ type: "call_webhook", webhook_id: id(1) }]);
    expect(toDbRule(parse([{ type: "call_webhook", webhook_id: id(2) }]), allowed)).toBe(CALL_WEBHOOK_GONE);
    expect(toDbRule(parse([{ type: "call_webhook", webhook_id: id(9) }]), allowed)).toBe(CALL_WEBHOOK_GONE);
    expect(toDbRule(parse([{ type: "call_webhook", webhook_id: id(1) }]), base)).toBe(CALL_WEBHOOK_NOT_ALLOWED);
    expect(ruleSchema.safeParse({ name: "כלל", trigger: "lead:created", conditions: [], actions: [{ type: "call_webhook", webhook_id: "x" }] }).success).toBe(false);
  });

  it("keeps a step the rule already holds, also when its destination was switched off", () => {
    // an admin whose plan lost api_access may still edit around a held step
    const held = { ...base, webhooks: [], ruleAdmin: true, storedActions: [{ type: "call_webhook", webhook_id: id(2) }] };
    const rule = toDbRule(parse([{ type: "create_note", body: "x" }, { type: "call_webhook", webhook_id: id(2) }]), held);
    if (typeof rule === "string") throw new Error(rule);
    expect(rule.actions).toContainEqual({ type: "call_webhook", webhook_id: id(2) });
    // another destination is a new step
    expect(toDbRule(parse([{ type: "call_webhook", webhook_id: id(1) }]), held)).toBe(CALL_WEBHOOK_NOT_ALLOWED);
    // a copy of a held step is a new step
    expect(toDbRule(parse([{ type: "call_webhook", webhook_id: id(2) }, { type: "call_webhook", webhook_id: id(2) }]), held)).toBe(CALL_WEBHOOK_NOT_ALLOWED);
  });

  it("a manage_automations grantee may only rename a rule holding the step or take the step out (review)", () => {
    const step = { type: "call_webhook", webhook_id: id(2) };
    const note = { type: "create_note", body: "x" };
    const grantee = { ...base, webhooks: [], storedActions: [note, step], storedConditions: [], storedTrigger: { type: "created", config: {} } };
    const renamed = toDbRule(parse([note, step]), grantee);
    if (typeof renamed === "string") throw new Error(renamed);
    expect(toDbRule(parse([note, step, { type: "create_note", body: "y" }]), grantee)).toBe(CALL_WEBHOOK_RULE_LOCKED);
    expect(toDbRule(parse([{ type: "create_note", body: "z" }, step]), grantee)).toBe(CALL_WEBHOOK_RULE_LOCKED);
    expect(toDbRule(parse([note, step]), { ...grantee, storedTrigger: { type: "updated", config: {} } })).toBe(CALL_WEBHOOK_RULE_LOCKED);
    // taking the step out leaves a rule without one: not judged
    expect(typeof toDbRule(parse([note]), grantee)).toBe("object");
    expect(onlyWebhookStepsRemoved([note, step, note], [note, note])).toBe(true);
    expect(onlyWebhookStepsRemoved([note, step], [step])).toBe(false);
    expect(sameJson({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true);
  });

  it("reads back into the builder and describes the destination by name", () => {
    const initial = fromDbRule({ entity: "lead", triggerType: "created", triggerConfig: {}, conditions: [], actions: [{ type: "call_webhook", webhook_id: id(1) }] } as never, { fields: {} } as never);
    expect(JSON.stringify(initial)).toContain(id(1));
    const described = describeRule({ entity: "lead", triggerType: "created", triggerConfig: {}, conditions: [], actions: [{ type: "call_webhook", webhook_id: id(1) }] }, base);
    expect(described.actions).toEqual(["שליחה ל-webhook: מערכת הנהלת חשבונות"]);
    expect(describeRule({ entity: "lead", triggerType: "created", triggerConfig: {}, conditions: [], actions: [{ type: "call_webhook", webhook_id: id(1) }] }, { ...base, webhooks: [] }).actions).toEqual([
      "שליחה ל-webhook: כתובת שמורה",
    ]);
  });

  it("round-trips in the visual tree, inside a branch too", () => {
    const steps = [
      { type: "call_webhook", webhook_id: id(1) },
      { type: "branch_if", conditions: [{ field: "email", op: "not_empty" }] },
      { type: "call_webhook", webhook_id: id(1) },
      { type: "branch_end" },
    ];
    const tree = parseFlow(steps, storedFlowKind);
    expect(tree).not.toBeNull();
    expect(flattenFlow(tree!)).toEqual(steps);
  });

  it("every error the engine's step raises reads in Hebrew, and the hints have messages", () => {
    const body = migration.slice(migration.indexOf("create or replace function app.automation_call_webhook("), migration.indexOf("revoke all on function app.automation_call_webhook("));
    const errors = [...body.matchAll(/raise exception '((?:[^']|'')+)'/g)].map((m) => m[1].replaceAll("''", "'"));
    expect(errors.length).toBeGreaterThan(4);
    for (const error of errors) expect(STEP_ERRORS[error], error).toBeTruthy();
    expect(planHintMessage("automation:webhook")).toBeTruthy();
    expect(planHintMessage("automation:webhook_admin")).toContain("בעלי העסק");
  });
});

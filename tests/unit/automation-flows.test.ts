import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { fromDbRule, FEATURE_MISSING_FLOWS, RUN_MANUAL_TEXT, toDbRule } from "@/features/automations/convert";
import { describeRule, STEP_ERRORS } from "@/features/automations/describe";
import { actionOffered, actionsFor } from "@/features/automations/definitions";
import { manualRunResult } from "@/features/automations/manual";
import { backfillMessage, DORMANT_WAIT_LINE, sumBackfill } from "@/features/automations/dormant-activation";
import type { Lookups } from "@/features/automations/queries";
import { ruleSchema } from "@/features/automations/schema";
import { FLOW_PROBLEM_TEXT, MANUAL_WAIT_TEXT, flowDepths, flowLogText, flowProblem, waitText } from "@/features/automations/flow";
import { fieldConditionsFor } from "@/features/automations/conditions";
import { KEPT_VERSIONS, parseVersions, restoreMessage, versionSaver } from "@/features/automations/versions";

import flowFixture from "./fixtures/automation-flows.json";
import { dbErrorMessage } from "@/lib/errors";

// a lead condition that needs no value (e.g. "has an email")
const CONDITION_KEY = fieldConditionsFor("lead").find((option) => option.input === "none")!.key;
const LEAD_RULE = "11111111-1111-4111-8111-111111111111";
const CONTACT_RULE = "22222222-2222-4222-8222-222222222222";

const lookups: Lookups = {
  statuses: [],
  sources: [],
  tags: [],
  pipelines: [],
  members: [],
  teams: [],
  reasons: [],
  fields: {},
  automationFlows: true,
  automations: [
    { id: LEAD_RULE, name: "כלל לידים", entity: "lead", isActive: true },
    { id: CONTACT_RULE, name: "כלל אנשי קשר", entity: "contact", isActive: true },
  ],
};

const build = (actions: Array<Record<string, unknown>>, l: Lookups = lookups) => {
  const parsed = ruleSchema.safeParse({ name: "בדיקה", trigger: "lead:created", conditions: [], actions });
  if (!parsed.success) return `schema: ${parsed.error.issues[0]?.message}`;
  return toDbRule(parsed.data, l);
};

describe("AUT-12: the run_automation step", () => {
  it("is offered only with the plan key, for every record type", () => {
    for (const entity of ["lead", "contact", "company", "deal", "task"] as const) expect(actionsFor(entity)).toContain("run_automation");
    expect(actionOffered("run_automation", { automationFlows: true })).toBe(true);
    expect(actionOffered("run_automation", { automationFlows: false })).toBe(false);
    // a saved rule keeps its own step
    expect(actionOffered("run_automation", { automationFlows: false }, "run_automation")).toBe(true);
  });

  it("names an existing rule of the same record type, and needs the key", () => {
    const ok = build([{ type: "run_automation", automation_id: LEAD_RULE }]);
    expect(typeof ok === "string" ? ok : ok.actions).toEqual([{ type: "run_automation", automation_id: LEAD_RULE }]);
    expect(build([{ type: "run_automation", automation_id: CONTACT_RULE }])).toBe("האוטומציה שנבחרה להפעלה לא קיימת או שהיא לסוג רשומה אחר.");
    // a button rule may be named only by a button rule
    const button = "44444444-4444-4444-8444-444444444444";
    const withButton = { ...lookups, automations: [...(lookups.automations ?? []), { id: button, name: "כפתור", entity: "lead", isActive: true, triggerType: "manual" }] };
    expect(build([{ type: "run_automation", automation_id: button }], withButton)).toBe(RUN_MANUAL_TEXT);
    expect(build([{ type: "run_automation", automation_id: "33333333-3333-4333-8333-333333333333" }])).toBe(
      "האוטומציה שנבחרה להפעלה לא קיימת או שהיא לסוג רשומה אחר.",
    );
    expect(build([{ type: "run_automation", automation_id: LEAD_RULE }], { ...lookups, automationFlows: false })).toBe(FEATURE_MISSING_FLOWS);
    expect(build([{ type: "run_automation" }])).toBe("schema: יש לבחור אוטומציה להפעלה.");
  });

  it("reads back into the builder and is described by the rule's name", () => {
    const actions = [{ type: "run_automation", automation_id: LEAD_RULE }];
    expect(fromDbRule({ name: "x", entity: "lead", triggerType: "created", triggerConfig: {}, conditions: [], actions })?.actions).toEqual([
      { type: "run_automation", automation_id: LEAD_RULE },
    ]);
    expect(describeRule({ entity: "lead", triggerType: "created", triggerConfig: {}, conditions: [], actions }, lookups).actions).toEqual([
      'הפעלת אוטומציה אחרת: "כלל לידים"',
    ]);
  });

  it("the engine's chain errors, the plan hint and the button's answer read in Hebrew", () => {
    for (const key of [
      "advanced automations are not in the plan",
      "automation chain too deep",
      "the automation to run is not in the plan",
      "a button automation cannot wait",
      "a wait does not run in a run a person started",
      "a button automation runs only from a button",
      "the automation to run no longer exists",
      "the automation to run is off",
      "the automation to run was skipped",
    ]) {
      expect(STEP_ERRORS[key], key).toBeTruthy();
    }
    expect(dbErrorMessage({ code: "P0001", message: "x", hint: "feature:automation_flows" })).toContain("שרשור אוטומציות");
    expect(dbErrorMessage({ code: "P0001", message: "x", hint: "automation:run_automation" })).toContain("לא יכולה להפעיל את עצמה");
    expect(manualRunResult({ ok: false, reason: "limit", detail: "feature" }).message).toContain("אינם כלולים בחבילה");
    // AUT-10: a press whose chained rule stopped at a wait
    expect(manualRunResult({ ok: true, status: "success", warning: "wait" })).toEqual({ ok: true, message: expect.stringContaining("נעצרה בהמתנה") });
    expect(backfillMessage(sumBackfill([{ ok: false, reason: "wait" }]))).toBe(DORMANT_WAIT_LINE);
  });
});

describe("AUT-10: waits and branches", () => {
  const emailFilled = [{ key: CONDITION_KEY, value: "" }];

  it("flowProblem answers as the database's parser on the shared fixture", () => {
    for (const c of flowFixture as Array<{ name: string; problem: string | null; actions: unknown[] }>) {
      expect(flowProblem(c.actions), c.name).toBe(c.problem);
    }
    expect(flowProblem(Array.from({ length: 61 }, () => ({ type: "branch_else" })))).toBe("too_many");
    expect(flowProblem("x")).toBe("shape");
  });

  it("the builder's steps become the stored flat list, and back", () => {
    const built = build([
      { type: "branch_if", conditions: emailFilled },
      { type: "create_note", body: "יש" },
      { type: "branch_else" },
      { type: "wait", amount: "2", unit: "hours" },
      { type: "branch_end" },
      { type: "wait_until", amount: "3", unit: "days", conditions: emailFilled },
      { type: "wait_else" },
      { type: "create_note", body: "לא הגיע" },
      { type: "wait_end" },
    ]);
    if (typeof built === "string") throw new Error(built);
    const stored = (built.actions as Array<Record<string, unknown>>).map((a) => a.type);
    expect(stored).toEqual(["branch_if", "create_note", "branch_else", "wait", "branch_end", "wait", "wait_else", "create_note", "wait_end"]);
    expect(built.actions[3]).toEqual({ type: "wait", amount: 2, unit: "hours" });
    expect(built.actions[5]).toMatchObject({ type: "wait", amount: 3, unit: "days" });
    expect(Array.isArray(built.actions[5].conditions)).toBe(true);
    const back = fromDbRule({ name: "x", entity: "lead", triggerType: "created", triggerConfig: {}, conditions: [], actions: built.actions as Array<Record<string, unknown>> });
    expect(back?.actions.map((a) => a.type)).toEqual(["branch_if", "create_note", "branch_else", "wait", "branch_end", "wait_until", "wait_else", "create_note", "wait_end"]);
    expect(JSON.parse(back!.actions[0].conditions)).toEqual(emailFilled);
    expect(back?.actions[5]).toMatchObject({ amount: "3", unit: "days" });
  });

  it("refuses a broken shape, a wait over 365 days, an empty condition and a plan without the key", () => {
    expect(build([{ type: "branch_if", conditions: emailFilled }, { type: "create_note", body: "x" }])).toBe(FLOW_PROBLEM_TEXT.shape);
    expect(build([{ type: "wait", amount: "366", unit: "days" }])).toBe(FLOW_PROBLEM_TEXT.wait);
    expect(build([{ type: "wait", amount: "8761", unit: "hours" }])).toBe(FLOW_PROBLEM_TEXT.wait);
    expect(build([{ type: "branch_if", conditions: [] }, { type: "branch_end" }])).toBe("schema: יש להוסיף לפחות תנאי אחד לפיצול או להמתנה.");
    expect(build([{ type: "wait", amount: "1", unit: "days" }], { ...lookups, automationFlows: false })).toBe(FEATURE_MISSING_FLOWS);
    // without waits or branches a rule keeps its 10 steps
    expect(build(Array.from({ length: 11 }, () => ({ type: "create_note", body: "x" })))).toBe("schema: עד 10 פעולות.");
    // a flow may hold more than 10 steps
    const long = build([{ type: "branch_if", conditions: emailFilled }, ...Array.from({ length: 11 }, () => ({ type: "create_note", body: "x" })), { type: "branch_end" }]);
    expect(typeof long === "string" ? long : long.actions.length).toBe(13);
    // digits only, as the engine: 5.0 is refused in both
    expect(build([{ type: "wait", amount: "5.0", unit: "days" }])).toBe("schema: משך ההמתנה הוא מספר שלם.");
    expect(flowProblem([{ type: "wait", amount: 5.5, unit: "days" }])).toBe("wait");
    // a button's rule never waits (and the builder does not offer it)
    const manual = ruleSchema.safeParse({ name: "כפתור", trigger: "lead:manual", conditions: [], actions: [{ type: "wait", amount: "1", unit: "days" }] });
    expect(manual.success && toDbRule(manual.data, lookups)).toBe(MANUAL_WAIT_TEXT);
    expect(dbErrorMessage({ code: "P0001", message: "x", hint: "automation:manual_wait" })).toContain("כפתור");
    expect(dbErrorMessage({ code: "P0001", message: "x", hint: "automation:run_manual" })).toContain("רק אוטומציה של כפתור");
  });

  it("describes the steps, indents them, and reads the run log", () => {
    const actions = [
      { type: "branch_if", conditions: [{ field: "email", op: "not_empty" }] },
      { type: "wait", amount: 1, unit: "days" },
      { type: "branch_end" },
    ];
    const text = describeRule({ entity: "lead", triggerType: "created", triggerConfig: {}, conditions: [], actions }, lookups).actions;
    expect(text[0].startsWith("פיצול: אם: ")).toBe(true);
    expect(text.slice(1)).toEqual(["המתנה: יום אחד", "סוף הפיצול"]);
    expect(flowDepths(["create_note", "branch_if", "wait_until", "wait_else", "create_note", "wait_end", "branch_else", "branch_end", "create_note"])).toEqual([
      0, 0, 1, 1, 2, 1, 0, 0, 0,
    ]);
    const when = (iso: string) => `[${iso}]`;
    expect(flowLogText({ action: "branch", branch: 2 }, when)).toBe("נבחר ענף 2");
    expect(flowLogText({ action: "branch", branch: "else" }, when)).toBe('נבחר הענף "אחרת"');
    expect(flowLogText({ action: "branch", branch: "none" }, when)).toBe("אף ענף לא התאים");
    expect(flowLogText({ action: "wait", until: "t" }, when)).toBe("המתנה עד [t]");
    expect(flowLogText({ action: "wait", held: false }, when)).toBe("התנאי לא התקיים עד הסוף");
    expect(flowLogText({ action: "create_note" }, when)).toBeNull();
    expect(waitText(3, "days")).toBe("3 ימים");
    expect(waitText(1, "hours")).toBe("שעה אחת");
    for (const key of ["the waits and branches of the automation are not valid", "the automation was switched off while waiting", "the business is closed"]) {
      expect(STEP_ERRORS[key], key).toBeTruthy();
    }
    expect(dbErrorMessage({ code: "P0001", message: "x", hint: "automation:flow" })).toContain("ההמתנות והפיצולים");
    expect(manualRunResult({ ok: true, status: "waiting" }).message).toContain("ממתינה");
  });
});

describe("AUT-11: versions", () => {
  it("parses the list, drops what is malformed, and names who saved", () => {
    const versions = parseVersions([
      { version_no: 3, name: "ג", trigger_type: "created", trigger_config: {}, conditions: [], actions: [{ type: "create_note", body: "x" }], is_active: true, saved_by: "u1", saved_at: "2026-11-30T10:00:00Z", restored_from: 1 },
      { version_no: "2", name: "ב" },
      null,
    ]);
    expect(versions).toEqual([
      { versionNo: 3, name: "ג", triggerType: "created", triggerConfig: {}, conditions: [], actions: [{ type: "create_note", body: "x" }], isActive: true, savedBy: "u1", savedAt: "2026-11-30T10:00:00Z", restoredFrom: 1 },
    ]);
    expect(parseVersions("x")).toEqual([]);
    const names = new Map([["u1", "דנה"]]);
    expect(versionSaver("u1", names)).toBe("דנה");
    expect(versionSaver(null, names)).toBe("המערכת");
    expect(versionSaver("u2", names)).toBe("משתמש/ת שכבר לא בעסק");
  });

  it("the restore answer reads in Hebrew", () => {
    expect(restoreMessage({ ok: true, unchanged: false })).toEqual({ ok: true, message: "האוטומציה חזרה לגרסה שנבחרה. השמירה נוספה כגרסה חדשה." });
    expect(restoreMessage({ ok: true, unchanged: true }).ok).toBe(true);
    expect(restoreMessage({ ok: false, reason: "not_found" }).ok).toBe(false);
    expect(KEPT_VERSIONS).toBe(20);
  });
});

describe("every stop reason of a waiting run has a Hebrew label (owner (596) ב)", () => {
  it("each text of the latest app.automation_wait_end is in STEP_ERRORS", () => {
    const dir = join(process.cwd(), "supabase/migrations");
    const file = readdirSync(dir)
      .filter((f) => f.endsWith(".sql"))
      .sort()
      .filter((f) => readFileSync(join(dir, f), "utf8").includes("function app.automation_wait_end("))
      .at(-1) as string;
    const sql = readFileSync(join(dir, file), "utf8");
    const body = sql.slice(sql.indexOf("function app.automation_wait_end("), sql.indexOf("revoke all on function app.automation_wait_end"));
    const texts = [...body.matchAll(/(?:then|else) '([^']+)'/g)].map((m) => m[1]);
    expect(texts).toContain("the lead was converted or marked not relevant");
    expect(texts).toContain("the conditions of the automation no longer hold");
    for (const text of texts) expect(STEP_ERRORS[text], text).toBeTruthy();
    expect(STEP_ERRORS["the lead was converted or marked not relevant"]).toBe("נעצר: הרשומה נסגרה (הליד הומר או סומן לא רלוונטי, או שהעסקה אבדה)");
  });
});

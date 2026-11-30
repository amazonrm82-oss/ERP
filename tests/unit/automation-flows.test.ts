import { describe, expect, it } from "vitest";

import { fromDbRule, FEATURE_MISSING_FLOWS, toDbRule } from "@/features/automations/convert";
import { describeRule, STEP_ERRORS } from "@/features/automations/describe";
import { actionOffered, actionsFor } from "@/features/automations/definitions";
import { manualRunResult } from "@/features/automations/manual";
import type { Lookups } from "@/features/automations/queries";
import { ruleSchema } from "@/features/automations/schema";
import { KEPT_VERSIONS, parseVersions, restoreMessage, versionSaver } from "@/features/automations/versions";
import { dbErrorMessage } from "@/lib/errors";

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
      "automation chain loop",
      "automation chain too deep",
      "the automation to run no longer exists",
      "the automation to run is off",
      "the automation to run was skipped",
    ]) {
      expect(STEP_ERRORS[key], key).toBeTruthy();
    }
    expect(dbErrorMessage({ code: "P0001", message: "x", hint: "feature:automation_flows" })).toContain("שרשור אוטומציות");
    expect(dbErrorMessage({ code: "P0001", message: "x", hint: "automation:run_automation" })).toContain("לא יכולה להפעיל את עצמה");
    expect(manualRunResult({ ok: false, reason: "limit", detail: "feature" }).message).toContain("אינם כלולים בחבילה");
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

import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { fromDbRule, toDbRule } from "@/features/automations/convert";
import { actionOffered, actionsFor } from "@/features/automations/definitions";
import { describeRule, STEP_ERRORS, STEP_WARNINGS } from "@/features/automations/describe";
import type { Lookups } from "@/features/automations/queries";
import { ruleSchema } from "@/features/automations/schema";

// AUT-02 (rest): the "create project" step: builder values -> stored rule -> builder values, and the texts.

const TEMPLATE = "11111111-1111-4111-8111-111111111111";
const OFF = "33333333-3333-4333-8333-333333333333";
const GONE = "22222222-2222-4222-8222-222222222222";
const MEMBER = "44444444-4444-4444-8444-444444444444";

const lookups: Lookups = {
  statuses: [],
  sources: [],
  tags: [],
  pipelines: [],
  members: [{ id: MEMBER, name: "דנה" }],
  teams: [],
  reasons: [],
  fields: {},
  projects: true,
  projectTemplates: [
    { id: TEMPLATE, name: "שיפוץ", isActive: true },
    { id: OFF, name: "ישנה", isActive: false },
  ],
};

// found by its name, so renumbering the migration at merge keeps the test
const ENGINE = readFileSync(
  `supabase/migrations/${readdirSync("supabase/migrations").find((file) => file.endsWith("_automation_create_project.sql"))}`,
  "utf8",
);

const parse = (trigger: string, actions: Array<Record<string, string>>) => ruleSchema.parse({ name: "כלל", trigger, conditions: [], actions });

describe("create project step (AUT-02)", () => {
  it("is offered on deals and contacts only, and only with the projects key (a saved rule keeps its own)", () => {
    for (const entity of ["deal", "contact"] as const) expect(actionsFor(entity)).toContain("create_project");
    for (const entity of ["lead", "company", "task"] as const) expect(actionsFor(entity)).not.toContain("create_project");
    expect(actionOffered("create_project", { projects: true })).toBe(true);
    expect(actionOffered("create_project", { projects: false })).toBe(false);
    expect(actionOffered("create_project", {}, "create_project")).toBe(true);
  });

  it("stores a plain step, a template, a name and a fallback owner, and reads them back", () => {
    const plain = toDbRule(parse("deal:won", [{ type: "create_project" }]), lookups);
    if (typeof plain === "string") throw new Error(plain);
    expect(plain.actions).toEqual([{ type: "create_project" }]);
    const full = toDbRule(parse("contact:created", [{ type: "create_project", template_id: TEMPLATE, name: " קליטה ", owner_id: MEMBER }]), lookups);
    if (typeof full === "string") throw new Error(full);
    expect(full.actions).toEqual([{ type: "create_project", template_id: TEMPLATE, name: "קליטה", owner_id: MEMBER }]);
    const back = fromDbRule({ name: "כלל", entity: "contact", triggerType: "created", triggerConfig: {}, conditions: [], actions: full.actions });
    expect(back?.actions).toEqual([{ type: "create_project", template_id: TEMPLATE, name: "קליטה", owner_id: MEMBER }]);
  });

  it("refuses another record type, a missing key, a gone or switched-off template and an unusable owner", () => {
    const project = (trigger: string, extra: Partial<Lookups> = {}, values: Record<string, string> = {}) =>
      toDbRule(parse(trigger, [{ type: "create_project", ...values }]), { ...lookups, ...extra });
    expect(project("lead:created")).toBe("פרויקט נוצר רק לעסקאות ולאנשי קשר.");
    expect(project("company:created")).toBe("פרויקט נוצר רק לעסקאות ולאנשי קשר.");
    expect(project("deal:won", { projects: false })).toBe("פרויקטים אינם כלולים בתוכנית של העסק.");
    expect(project("deal:won", {}, { template_id: GONE })).toBe("התבנית שנבחרה כבר לא קיימת.");
    expect(project("deal:won", {}, { template_id: OFF })).toBe("התבנית שנבחרה כבר לא קיימת.");
    expect(project("deal:won", {}, { owner_id: GONE })).toBe("המשתמש שנבחר כבר לא פעיל.");
    expect(ruleSchema.safeParse({ name: "כלל", trigger: "deal:won", conditions: [], actions: [{ type: "create_project", template_id: "x" }] }).success).toBe(false);
    // one project step per rule
    expect(toDbRule(parse("deal:won", [{ type: "create_project" }, { type: "create_project", name: "שני" }]), lookups)).toBe("אפשר רק פעולת יצירת פרויקט אחת בכלל.");
  });

  it("says the step in Hebrew; every engine error and warning has a Hebrew text", () => {
    const text = describeRule(
      {
        entity: "deal",
        triggerType: "deal_won",
        triggerConfig: {},
        conditions: [],
        actions: [{ type: "create_project" }, { type: "create_project", template_id: TEMPLATE, name: "פרויקט: {{name}}", owner_id: MEMBER }],
      },
      lookups,
    ).actions;
    expect(text).toEqual([
      "יצירת פרויקט: בשם הרשומה, לאחראי על הרשומה",
      'יצירת פרויקט: "פרויקט: {{name}}", מתבנית "שיפוץ", לאחראי על הרשומה (גיבוי: דנה)',
    ]);
    for (const error of [
      "a project is made on a deal or a contact",
      "the record is in the recycle bin",
      "the business cannot write",
      "projects are not in the plan",
      "the projects module is off",
      "the project template no longer exists",
    ]) {
      expect(STEP_ERRORS[error], error).toBeTruthy();
      expect(ENGINE, error).toContain(`raise exception '${error}'`);
    }
    for (const warning of [
      "a project from this rule already exists for this record",
      "the record owner is not usable, the project has no owner",
      "the deal is not won, no project was made",
      "the deal already has a project",
    ]) {
      expect(STEP_WARNINGS[warning], warning).toBeTruthy();
      expect(ENGINE, warning).toContain(`'${warning}'`);
    }
  });

  it("the engine keeps every earlier step: the new body is the previous one plus this branch, and reuses the template path", () => {
    for (const action of ["create_task", "create_deal", "create_note", "create_quote", "send_sms", "send_email", "send_whatsapp", "call_webhook", "prepare_document", "create_project"]) {
      expect(ENGINE, action).toContain(`v_type = '${action}'`);
    }
    expect(ENGINE).toContain("perform app.project_apply_template_core(v_org, v_id, v_template.id)");
    // the once rule is kept in its own table, never read from the run log
    expect(ENGINE).toContain("insert into app.automation_projects");
    expect(ENGINE).not.toContain("from public.automation_runs");
  });
});

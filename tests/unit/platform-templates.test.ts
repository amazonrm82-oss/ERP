import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { toDbRule } from "@/features/automations/convert";
import { ruleSchema } from "@/features/automations/schema";
import { resolveTemplateRule, sampleLookups } from "@/features/automations/stored-templates";
import { TEMPLATES } from "@/features/automations/templates";
import { INDUSTRY_KITS, previewAny, previewOf } from "@/features/industry-templates/kits";
import { parseStoredTemplates, TEMPLATE_AUTOMATION_ENTITIES, TEMPLATE_AUTOMATION_TRIGGERS } from "@/features/industry-templates/stored";
import { INDUSTRY_TEMPLATES, templateProducts } from "@/features/industry-templates/templates";
import { parseIdList, platformSaveError, TEMPLATE_PROBLEM_TEXT } from "@/features/platform/templates";

// ADM-06: the screens read the platform's stored templates the same way they read the code's copy.
describe("stored industry templates (ADM-06)", () => {
  const rows = [
    ...INDUSTRY_KITS.map((k, i) => ({ key: k.template.industry, kind: "kit", version: 1 + i, body: k, products: null })),
    ...INDUSTRY_TEMPLATES.map((t) => ({ key: t.industry, kind: "template", version: 1, body: t, products: templateProducts(t.industry) })),
  ];

  it("parses every code template and kit as stored", () => {
    const parsed = parseStoredTemplates(JSON.parse(JSON.stringify(rows)));
    expect(parsed.map((p) => p.key)).toEqual(rows.map((r) => r.key));
    for (const p of parsed) {
      const kit = INDUSTRY_KITS.find((k) => k.template.industry === p.key) ?? null;
      expect(p.kit).toEqual(kit ? JSON.parse(JSON.stringify(kit)) : null);
      expect(p.title).toBe(kit?.template.title ?? INDUSTRY_TEMPLATES.find((t) => t.industry === p.key)!.title);
    }
  });

  it("skips a row whose key and body disagree or whose shape is wrong", () => {
    expect(parseStoredTemplates([{ ...rows[0], key: "other_key" }])).toEqual([]);
    expect(parseStoredTemplates([{ ...rows[2], body: { title: "x" } }])).toEqual([]);
    expect(parseStoredTemplates("nope")).toEqual([]);
  });

  it("previews a stored template exactly like the code's copy", () => {
    const existing = { pipelines: [], statuses: ["נקבע תור"], sources: [], fields: [], automations: [], products: ["טיפול"] };
    const kitExisting = { meetingTypes: ["טיפול"], messageTemplates: [], whatsappTemplates: [], forms: [], leadViews: [], punchCards: true };
    for (const p of parseStoredTemplates(JSON.parse(JSON.stringify(rows)))) {
      expect(previewOf(p, existing, kitExisting), p.key).toEqual(previewAny(p.key, existing, kitExisting));
    }
  });
});

describe("stored automation templates (ADM-06)", () => {
  it("every code template passes the builder's checks on the sample business used when the platform saves", () => {
    for (const template of TEMPLATES) {
      const rule = { trigger_to: { status_name: "לא ענה" } };
      const lookups = sampleLookups(rule);
      const built = template.build!(lookups);
      expect(built, template.key).not.toBeNull();
      const parsed = ruleSchema.safeParse(built);
      expect(parsed.success, template.key).toBe(true);
      expect(typeof toDbRule(parsed.data!, lookups), template.key).toBe("object");
    }
  });

  it("fills only its two placeholders", () => {
    const lookups = sampleLookups({ trigger_to: { status_name: "לא ענה" } });
    expect(resolveTemplateRule({ trigger_to: { status_name: "לא ענה" }, actions: [] }, lookups)).toEqual({ trigger_to: lookups.statuses[0].id, actions: [] });
    expect(resolveTemplateRule({ trigger_to: { status_name: "אחר" }, actions: [] }, lookups)).toBeNull();
    expect(resolveTemplateRule({ actions: [{ type: "create_deal", pipeline_id: { pipeline: "first_open" } }] }, lookups)).toEqual({
      actions: [{ type: "create_deal", pipeline_id: lookups.pipelines[0].id }],
    });
    expect(resolveTemplateRule({ actions: [{ type: "notify", pipeline_id: { pipeline: "first_open" } }] }, lookups)).toBeNull();
    expect(resolveTemplateRule({ actions: [{ type: "create_deal", pipeline_id: { pipeline: "first_open" } }] }, { statuses: [], pipelines: [] })).toBeNull();
  });
});

describe("platform screen helpers (ADM-06)", () => {
  it("reads business id lists and maps refusals to Hebrew", () => {
    const id = "6f1c2f0e-2a4b-4c4d-8e9f-0a1b2c3d4e5f";
    expect(parseIdList(`${id.toUpperCase()}\n${id}, `)).toEqual({ ids: [id], bad: false });
    expect(parseIdList("x").bad).toBe(true);
    expect(platformSaveError({ code: "22023", hint: "platform_template:fields" }, TEMPLATE_PROBLEM_TEXT)).toBe(TEMPLATE_PROBLEM_TEXT.fields);
    expect(platformSaveError({ code: "42501" }, TEMPLATE_PROBLEM_TEXT)).toContain("הרשאה");
  });
});

// ADM-06 review (L1, L3): the database and the app accept the same shapes
describe("the migration's lists equal the app's (ADM-06)", () => {
  const dir = join(process.cwd(), "supabase/migrations");
  const file = readdirSync(dir).find((f) => f.endsWith("_platform_templates_rollout.sql"))!;
  const sql = readFileSync(join(dir, file), "utf8");
  const list = (re: RegExp) => [...(sql.match(re)?.[1] ?? "").matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);

  it("a template automation's record types and triggers", () => {
    expect(list(/v ->> 'entity_type' not in \(([^)]*)\)/)).toEqual([...TEMPLATE_AUTOMATION_ENTITIES]);
    expect(list(/v ->> 'trigger_type' not in \(([^)]*)\)/)).toEqual([...TEMPLATE_AUTOMATION_TRIGGERS]);
  });

  it("an automation template rule's top-level keys are the builder's", () => {
    // the latest app.automation_template_problem (HEB-04 redefined it with trigger_calendar)
    const latest = readdirSync(dir)
      .filter((f) => f.endsWith(".sql"))
      .sort()
      .map((f) => readFileSync(join(dir, f), "utf8"))
      .filter((text) => /create or replace function app\.automation_template_problem\(/.test(text))
      .pop()!;
    const keys = [...(latest.match(/app\.template_keys_ok\(p_rule, array\[([^\]]*)\]\)/)?.[1] ?? "").matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect([...keys].sort()).toEqual(Object.keys(ruleSchema.shape).sort());
  });
});

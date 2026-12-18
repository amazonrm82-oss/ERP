import { describe, expect, it } from "vitest";

import { conditionsFromDb, conditionsToDb, describeConditions, fitConditions } from "@/features/automations/conditions";
import { toDbRule } from "@/features/automations/convert";
import type { Lookups } from "@/features/automations/queries";
import { ruleSchema } from "@/features/automations/schema";
import type { FieldDefinition } from "@/features/custom-fields/types";

// AUT-15 review: the builder's custom field conditions (schema, held conditions, descriptions, record type change).

const field = (key: string, label: string, type: FieldDefinition["type"], options: string[] = [], isActive = true): FieldDefinition =>
  ({ id: `id-${key}`, key, label, type, options, isRequired: false, isActive, helpText: null }) as FieldDefinition;

const leadFields = [field("vip", "לקוח VIP", "checkbox"), field("segment", "פלח", "select", ["קטן", "גדול"]), field("note", "הערה", "text")];

const lookups = (fields: Lookups["fields"], extra: Partial<Lookups> = {}): Lookups => ({
  statuses: [],
  sources: [],
  tags: [],
  pipelines: [],
  members: [],
  teams: [],
  reasons: [],
  fields,
  ...extra,
});

const rule = (conditions: unknown[]) => ({ name: "כלל", trigger: "lead:created", conditions, actions: [{ type: "create_note", body: "הערה" }] });

describe("custom field conditions in the builder (AUT-15)", () => {
  it("a rule's own condition with is_true or empty needs no value", () => {
    const parsed = ruleSchema.safeParse(rule([{ key: "cf:vip", op: "is_true" }, { key: "cf:note", op: "empty" }]));
    expect(parsed.success).toBe(true);
    const stored = toDbRule(parsed.data!, lookups({ lead: leadFields }));
    expect(typeof stored).not.toBe("string");
    expect((stored as { conditions: unknown[] }).conditions).toEqual([
      { field: "cf:vip", op: "is_true" },
      { field: "cf:note", op: "empty" },
    ]);
  });

  it("an operator that compares still needs a value", () => {
    const parsed = ruleSchema.safeParse(rule([{ key: "cf:segment", op: "eq" }]));
    expect(parsed.success).toBe(false);
  });

  it("takes a value up to 200 characters, as the database", () => {
    expect(ruleSchema.safeParse(rule([{ key: "cf:note", op: "contains", value: "א".repeat(200) }])).success).toBe(true);
    expect(ruleSchema.safeParse(rule([{ key: "cf:note", op: "contains", value: "א".repeat(201) }])).success).toBe(false);
  });

  it("saves a held condition unchanged after its field was hidden or its option removed", () => {
    const held = [
      { field: "cf:segment", op: "eq", value: "בינוני" },
      { any: [{ field: "cf:vip", op: "is_true" }, { field: "cf:note", op: "eq", value: "x" }] },
    ];
    const now = { lead: [field("vip", "לקוח VIP", "checkbox", [], false), leadFields[1], leadFields[2]] };
    const items = conditionsFromDb(held, "lead", now);
    expect(conditionsToDb(items, "lead", lookups(now, { storedConditions: held }))).toEqual(held);
    // without the stored rule (a new rule) the same conditions are refused
    expect(typeof conditionsToDb(items, "lead", lookups(now))).toBe("string");
    // a condition held in a step counts too
    expect(conditionsToDb(items, "lead", lookups(now, { storedActions: [{ type: "branch_if", conditions: held }] }))).toEqual(held);
    // a changed condition is judged again
    const changed = conditionsFromDb([{ field: "cf:segment", op: "eq", value: "בינוני" }], "lead", now).map((leaf) => ({ ...leaf, op: "neq" }));
    expect(typeof conditionsToDb(changed, "lead", lookups(now, { storedConditions: held }))).toBe("string");
  });

  it("describes a condition by the field of the rule's own record type", () => {
    const fields = { lead: [field("tier", "דרגת ליד", "text")], contact: [field("tier", "דרגת איש קשר", "text")] };
    expect(describeConditions([{ field: "cf:tier", op: "empty" }], lookups(fields), "lead")[0]).toContain("דרגת ליד");
    expect(describeConditions([{ field: "cf:tier", op: "empty" }], lookups({ contact: fields.contact }), "lead")[0]).toContain("(שדה שהוסר)");
    expect(describeConditions([{ field: "cf:tier", op: "empty", on: "contact" }], lookups(fields), "deal")[0]).toContain("דרגת איש קשר");
  });

  it("drops a custom field condition the new record type does not have", () => {
    const items = [{ key: "cf:segment", op: "eq", value: "קטן" }, { key: "cf:vip", op: "is_true", value: "" }];
    const fields = { lead: leadFields, contact: [field("vip", "VIP", "checkbox")] };
    expect(fitConditions(items, "contact", fields)).toEqual([{ key: "cf:vip", op: "is_true", value: "" }]);
    // without fields (the same record type) both stay
    expect(fitConditions(items, "contact")).toEqual(items);
  });

  it("a condition on a sensitive field is an owner's or an admin's; a held one stays (owner (795) ג)", () => {
    const fund = { ...field("health_fund", "קופת חולים", "select", ["מכבי", "כללית"]), privacyClass: "sensitive" } as FieldDefinition;
    const fields = { lead: [...leadFields, fund] };
    const items = [{ key: "cf:health_fund", op: "eq", value: "מכבי" }];
    expect(conditionsToDb(items, "lead", lookups(fields, { ruleAdmin: true }))).toEqual([{ field: "cf:health_fund", op: "eq", value: "מכבי" }]);
    expect(conditionsToDb(items, "lead", lookups(fields, { ruleAdmin: false }))).toBe("רק בעלים ומנהלי מערכת יכולים להוסיף או לשנות תנאי על שדה רגיש.");
    expect(conditionsToDb(items, "lead", lookups(fields))).toEqual(expect.any(String));
    // held unchanged: saved by anyone who may edit the rule
    const held = [{ field: "cf:health_fund", op: "eq", value: "מכבי" }];
    expect(conditionsToDb(items, "lead", lookups(fields, { storedConditions: held }))).toEqual(held);
    // changed: an owner's or an admin's again
    expect(typeof conditionsToDb([{ ...items[0], value: "כללית" }], "lead", lookups(fields, { storedConditions: held }))).toBe("string");
    // a field that is not sensitive is not affected
    expect(conditionsToDb([{ key: "cf:segment", op: "eq", value: "קטן" }], "lead", lookups(fields))).toEqual([{ field: "cf:segment", op: "eq", value: "קטן" }]);
  });
});

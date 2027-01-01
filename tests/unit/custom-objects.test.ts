import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { customFieldOwner, fieldTypesFor, isCustomFieldOwner, isFieldOwner, isRecordFieldObject, PRODUCT_FIELD_EXCLUDED_TYPES } from "@/features/custom-fields/types";
import { createFieldSchema } from "@/features/custom-fields/schema";
import { cleanRecordTitle, cleanTypeName, CUSTOM_OBJECT_ICONS } from "@/features/custom-objects/model";
import { customObjectFieldsPath, customObjectListPath, newCustomObjectRecordPath } from "@/features/custom-objects/paths";
import { EXPORT_TABLES } from "@/features/imports/export-build";
import { PERSON_EXPORT_LEFT_OUT, PERSON_EXPORT_TABLES } from "@/features/privacy-export/build";
import { dbErrorMessage } from "@/lib/errors";

function migration(suffix: string): string {
  const dir = join(process.cwd(), "supabase/migrations");
  const file = readdirSync(dir).find((name) => name.endsWith(suffix));
  expect(file, suffix).toBeDefined();
  return readFileSync(join(dir, file as string), "utf8");
}

const TYPE = "0b8f8a2e-5c1d-4e7a-9f00-1234567890ab";

describe("FLD-13: custom objects", () => {
  const sql = migration("_custom_objects.sql");

  it("the icon list equals the table's check", () => {
    const check = /icon is null or icon in \(([^)]*)\)/.exec(sql)?.[1] ?? "";
    expect([...check.matchAll(/'([a-z_]+)'/g)].map((m) => m[1])).toEqual([...CUSTOM_OBJECT_ICONS]);
  });

  it("a custom object field refuses the product rule's types, as the trigger does, and the cap is the plan's quota", () => {
    const refused = /new\.field_type in \(([^)]*)\) then\s+raise exception 'a custom object field/.exec(sql)?.[1] ?? "";
    expect([...refused.matchAll(/'([a-z_]+)'/g)].map((m) => m[1])).toEqual([...PRODUCT_FIELD_EXCLUDED_TYPES]);
    expect(sql).toContain("app.org_limit(new.organization_id, 'max_custom_objects')");
    expect(sql).not.toMatch(/update public\.plans/);
    const owner = customFieldOwner(TYPE);
    for (const type of PRODUCT_FIELD_EXCLUDED_TYPES) expect(fieldTypesFor(owner)).not.toContain(type);
    expect(fieldTypesFor(owner)).toContain("select");
  });

  it("a custom owner is a field owner but not a record type; the field schema takes it and refuses a user field", () => {
    const owner = customFieldOwner(TYPE.toUpperCase());
    expect(owner).toBe(`custom:${TYPE}`);
    expect(isCustomFieldOwner(owner)).toBe(true);
    expect(isFieldOwner(owner)).toBe(true);
    expect(isRecordFieldObject(owner)).toBe(false);
    expect(isFieldOwner("custom:nope")).toBe(false);
    const base = { label: "חדרים", options: "", help_text: "", is_required: null, object_type: owner };
    expect(createFieldSchema.safeParse({ ...base, field_type: "number" }).success).toBe(true);
    expect(createFieldSchema.safeParse({ ...base, field_type: "user" }).success).toBe(false);
    expect(createFieldSchema.safeParse({ ...base, field_type: "text", is_unique: "on" }).success).toBe(false);
    expect(createFieldSchema.safeParse({ ...base, object_type: "custom:x", field_type: "text" }).success).toBe(false);
  });

  it("names and titles: trimmed, one line, within their length", () => {
    expect(cleanTypeName("  נכס ")).toBe("נכס");
    expect(cleanTypeName("")).toBeNull();
    expect(cleanTypeName("א".repeat(41))).toBeNull();
    expect(cleanTypeName("א\nב")).toBeNull();
    expect(cleanRecordTitle("דירה ברחוב הרצל 5")).toBe("דירה ברחוב הרצל 5");
    expect(cleanRecordTitle("א".repeat(201))).toBeNull();
  });

  it("paths", () => {
    expect(customObjectListPath("o", TYPE, { q: "הרצל", page: 2 })).toBe(`/o/o/objects/${TYPE}?q=%D7%94%D7%A8%D7%A6%D7%9C&page=2`);
    expect(newCustomObjectRecordPath("o", TYPE, { contactId: "c" })).toBe(`/o/o/objects/${TYPE}/new?contact=c`);
    expect(customObjectFieldsPath("o", TYPE)).toBe(`/o/o/settings/fields?object=custom:${TYPE}`);
  });

  it("both tables are in the full export; the records are in the person's export", () => {
    const tables = EXPORT_TABLES.map((t) => t.table);
    expect(tables).toContain("custom_object_types");
    expect(tables).toContain("custom_object_records");
    expect(PERSON_EXPORT_TABLES).toContain("custom_object_records");
    expect(PERSON_EXPORT_LEFT_OUT.custom_object_types).toBeDefined();
  });

  it("every hint has a Hebrew message", () => {
    for (const hint of [
      "feature:custom_objects",
      "limit:max_custom_objects",
      "custom_object_type:in_use",
      "custom_object_record:type_inactive",
      "custom_object_record:link",
      "custom_field:custom_object_type",
      "custom_field:custom_object_unique",
      "custom_field:custom_object_condition",
    ]) {
      const message = dbErrorMessage({ code: "P0001", message: "x", hint } as never, "FALLBACK");
      expect(message, hint).not.toBe("FALLBACK");
      expect(message, hint).toMatch(/[א-ת]/);
    }
  });
});

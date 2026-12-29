import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { createFieldSchema } from "@/features/custom-fields/schema";
import { FIELD_OBJECTS, FIELD_OWNERS, fieldTypesFor, isRecordFieldObject, PRODUCT_FIELD_EXCLUDED_TYPES } from "@/features/custom-fields/types";
import { currentImageRows, isProductImageType, PRODUCT_IMAGE_TYPES } from "@/features/products/image";

// PRD-01 follow-up: products carry custom fields (migration product_custom_fields) and one image (migration product_images).
const dir = path.join(process.cwd(), "supabase/migrations");
const read = (suffix: string) => readFileSync(path.join(dir, readdirSync(dir).find((f) => f.endsWith(suffix))!), "utf8");

describe("product custom fields", () => {
  const migration = read("_product_custom_fields.sql");

  it("the excluded types are the database's (field_definitions_aa_product_check)", () => {
    const listed = /new\.field_type in \(([^)]*)\)/.exec(migration)?.[1] ?? "";
    expect(listed.split(",").map((part) => part.trim().replace(/'/g, ""))).toEqual([...PRODUCT_FIELD_EXCLUDED_TYPES]);
  });

  it("object_type takes 'product' beside the record types", () => {
    const listed = /field_definitions_object_type_check\s+check \(object_type in \(([^)]*)\)\)/.exec(migration)?.[1] ?? "";
    expect(listed.split(",").map((part) => part.trim().replace(/'/g, ""))).toEqual([...FIELD_OWNERS]);
    expect(FIELD_OWNERS.filter(isRecordFieldObject)).toEqual([...FIELD_OBJECTS]);
  });

  it("a product field is offered only the plain types; a record keeps every type", () => {
    const offered = fieldTypesFor("product");
    for (const type of PRODUCT_FIELD_EXCLUDED_TYPES) expect(offered).not.toContain(type);
    expect(offered).toContain("select");
    expect(fieldTypesFor("lead")).toContain("record_link");
  });

  it("the form refuses an excluded type and a unique product field", () => {
    const base = { label: "צבע", options: "", help_text: "", is_required: null, is_read_only: null, object_type: "product" };
    expect(createFieldSchema.safeParse({ ...base, field_type: "text", is_unique: null }).success).toBe(true);
    expect(createFieldSchema.safeParse({ ...base, field_type: "file", is_unique: null }).success).toBe(false);
    expect(createFieldSchema.safeParse({ ...base, field_type: "text", is_unique: "on" }).success).toBe(false);
    expect(createFieldSchema.safeParse({ ...base, object_type: "lead", field_type: "text", is_unique: "on" }).success).toBe(true);
  });
});

describe("product images", () => {
  it("the types are the database's (app.product_image_types)", () => {
    const listed = /array\[([^\]]*)\]::text\[\]/.exec(read("_product_images.sql"))?.[1] ?? "";
    expect(listed.split(",").map((part) => part.trim().replace(/'/g, ""))).toEqual([...PRODUCT_IMAGE_TYPES]);
    expect(isProductImageType("IMAGE/PNG")).toBe(true);
    expect(isProductImageType("image/svg+xml")).toBe(false);
    expect(isProductImageType("application/pdf")).toBe(false);
  });

  it("the image is each product's newest confirmed row", () => {
    const rows = [
      { id: "1", product_id: "p1", storage_path: "o/1", created_at: "2026-12-01T10:00:00Z" },
      { id: "2", product_id: "p1", storage_path: "o/2", created_at: "2026-12-02T10:00:00Z" },
      { id: "3", product_id: "p2", storage_path: "o/3", created_at: "2026-12-01T10:00:00Z" },
      { id: "4", product_id: null, storage_path: "o/4", created_at: "2026-12-05T10:00:00Z" },
    ];
    const current = currentImageRows(rows);
    expect(current.get("p1")?.id).toBe("2");
    expect(current.get("p2")?.id).toBe("3");
    expect(current.size).toBe(2);
  });
});

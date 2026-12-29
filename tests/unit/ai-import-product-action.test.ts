import { beforeEach, describe, expect, it, vi } from "vitest";

import { importFieldOwner } from "@/features/ai/import-ai";

// Owner (1038) א with review of ccecb856: a products import maps product custom fields, so the AI suggestion's
// server-side guard (review M2) reads the product field definitions too: a column mapped to a product field marked
// sensitive is never sent to the model, and its key is dropped from the offered targets.

const ORG = "11111111-1111-4111-8111-111111111111";

const runAiAction = vi.fn();
const listFieldDefinitions = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("@/lib/action-context", () => ({ actionContext: async () => ({ ok: true, supabase: {}, user: { id: "u1" } }) }));
vi.mock("@/features/shell/queries", () => ({ getOrgContext: async () => ({ canWrite: true, role: "owner" }) }));
vi.mock("@/features/permissions/queries", () => ({ getMyPermissions: async () => [] }));
vi.mock("@/features/custom-fields/queries", () => ({ listFieldDefinitions }));
vi.mock("@/features/ai/run-server", () => ({ runAiAction }));

const { suggestImportAction } = await import("@/features/ai/import-actions");

beforeEach(() => {
  runAiAction.mockReset();
  runAiAction.mockResolvedValue({ ok: true, text: '{"columns":[]}', trimmed: false, cut: false });
  listFieldDefinitions.mockReset();
  listFieldDefinitions.mockResolvedValue([
    { id: "f1", key: "supplier_code", label: "קוד ספק", type: "text", options: [], isRequired: false, isActive: true, helpText: null, privacyClass: "sensitive" },
    { id: "f2", key: "color", label: "צבע", type: "text", options: [], isRequired: false, isActive: true, helpText: null, privacyClass: null },
  ]);
});

describe("AI import suggestion for products (owner (1038) א)", () => {
  it("reads the product fields, never the task's (tasks have none)", () => {
    expect(importFieldOwner("product")).toBe("product");
    expect(importFieldOwner("lead")).toBe("lead");
    expect(importFieldOwner("task")).toBeNull();
  });

  it("a column mapped to a sensitive product field is never sent, and its key is not offered", async () => {
    const result = await suggestImportAction(ORG, {
      entity: "product",
      headers: ["שם המוצר", "Code", "Colour"],
      rows: [["כיסא", "SECRET-778", "אדום"]],
      targets: [
        { key: "name", label: "שם המוצר" },
        { key: "cf:supplier_code", label: "קוד ספק (שדה מותאם)" },
        { key: "cf:color", label: "צבע (שדה מותאם)" },
      ],
      sensitive: [],
      mapping: ["name", "cf:supplier_code", ""],
    });
    expect(result.ok).toBe(true);
    expect(listFieldDefinitions).toHaveBeenCalledWith(ORG, "product", { includeInactive: true });
    expect(runAiAction).toHaveBeenCalledTimes(1);
    const [, , input, options] = runAiAction.mock.calls[0] as [string, string, string, { system: string }];
    expect(input).not.toContain("SECRET-778");
    expect(input).toContain("אדום");
    expect(options.system).not.toContain("cf:supplier_code");
    expect(options.system).toContain("cf:color");
  });
});

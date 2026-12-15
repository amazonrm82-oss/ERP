import { describe, expect, it, vi } from "vitest";

import type { SetupProposal } from "@/features/ai/setup-ai";

// RVW-200 (a): AIX-01's approval reads three counts (a new sales process's place and whether it is the default, the
// statuses' and a field's place). A failed count never writes with a guessed place: the item is reported as skipped and
// nothing is inserted for it.

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => fake.client }));
vi.mock("@/features/industry-templates/queries", () => ({
  getExistingLists: async () => ({ pipelines: [], statuses: [], sources: [], fields: [], automations: [] }),
  getTemplatePreviews: async () => ({}),
}));
vi.mock("@/features/industry-templates/apply", () => ({ applyTemplate: async () => ({ ok: true, data: {} }) }));

type Result = { data?: unknown; count?: number | null; error: { message: string; code: string; hint: string | null; details: string | null } | null };

function makeFake(failCounts: Set<string>) {
  const inserts: { table: string; row: unknown }[] = [];
  const chain = (result: Result) => {
    const c: Record<string, unknown> = {
      then: (ok: (r: Result) => unknown) => Promise.resolve(result).then(ok),
    };
    for (const m of ["eq", "is", "order", "in", "select", "single"]) c[m] = () => c;
    return c;
  };
  const client = {
    rpc: async () => ({ error: null }),
    from: (table: string) => ({
      select: (_cols: string, opts?: { count?: string; head?: boolean }) =>
        opts?.head
          ? chain(failCounts.has(table) ? { count: null, error: { message: "boom", code: "57014", hint: null, details: null } } : { count: 2, error: null })
          : chain({ data: [], error: null }),
      insert: (row: unknown) => {
        inserts.push({ table, row });
        return chain({ data: { id: "00000000-0000-4000-8000-000000000001" }, error: null });
      },
      delete: () => chain({ error: null }),
    }),
  };
  return { client, inserts };
}

const fake: ReturnType<typeof makeFake> = makeFake(new Set());

const proposal: SetupProposal = {
  template: null,
  pipeline: { name: "מכירות", stages: [{ name: "חדש", kind: "open", probability: 10, color: null }] },
  statuses: ["חדש לגמרי"],
  sources: [],
  fields: [{ object_type: "lead", label: "עיר", field_type: "text", options: [] }],
  automations: [],
  messages: [],
};

async function apply(failCounts: string[]) {
  const made = makeFake(new Set(failCounts));
  fake.client = made.client;
  fake.inserts = made.inserts;
  const { applySetupProposal } = await import("@/features/ai/setup-server");
  const answer = await applySetupProposal(made.client as never, "org", proposal);
  return { answer, inserts: made.inserts };
}

describe("AIX-01 approval: counts that fail (RVW-200 (a))", () => {
  it("every count read: the items are made at the counted place", async () => {
    const { answer, inserts } = await apply([]);
    expect(answer.ok).toBe(true);
    expect(inserts.find((i) => i.table === "pipelines")?.row).toMatchObject({ position: 2, is_default: false });
    expect(inserts.find((i) => i.table === "lead_statuses")?.row).toMatchObject({ position: 2 });
    expect(inserts.find((i) => i.table === "field_definitions")?.row).toMatchObject({ position: 2 });
  });

  it("a failed count skips its item and inserts nothing for it", async () => {
    const { answer, inserts } = await apply(["pipelines", "lead_statuses", "field_definitions"]);
    expect(answer.ok).toBe(true);
    expect(inserts.map((i) => i.table)).toEqual([]);
    if (!answer.ok) return;
    expect(answer.result.counts).toMatchObject({ pipelines: 0, stages: 0, statuses: 0, fields: 0 });
    expect(answer.result.skipped.map((s) => s.item)).toEqual(["מכירות", "חדש לגמרי", "עיר"]);
  });
});

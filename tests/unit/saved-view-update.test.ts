import { beforeEach, describe, expect, it, vi } from "vitest";

import { NOT_FOUND_OR_FORBIDDEN } from "@/lib/errors";
import { latestMigrationText } from "./helpers/migrations";

// LST-04: a saved view is changed (the list's current filters, sort and columns, or its name) by the update policy's
// rule: the view's owner or an admin, in a business that takes changes. The action writes only what it changes, and a
// view the policy hides answers "not found or not permitted" (0 rows selected back).

const ORG = "11111111-1111-4111-8111-111111111111";
const VIEW = "22222222-2222-4222-8222-222222222222";

type Call = { table: string; patch: Record<string, unknown>; eqs: Array<[string, unknown]> };
const calls: Call[] = [];
let rows: Array<{ id: string }> = [{ id: VIEW }];

const supabase = {
  from(table: string) {
    const call: Call = { table, patch: {}, eqs: [] };
    const chain = {
      update(patch: Record<string, unknown>) {
        call.patch = patch;
        calls.push(call);
        return chain;
      },
      eq(column: string, value: unknown) {
        call.eqs.push([column, value]);
        return chain;
      },
      select: async () => ({ data: rows, error: null }),
    };
    return chain;
  },
};

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/action-context", () => ({ actionContext: async () => ({ ok: true, supabase, user: { id: "u1" } }) }));

const { renameViewAction, updateViewAction } = await import("@/features/views/actions");

const form = (entries: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
};

beforeEach(() => {
  calls.length = 0;
  rows = [{ id: VIEW }];
});

describe("updating a saved view", () => {
  it("writes only the config: the known filter keys, a valid sort and the columns", async () => {
    const result = await updateViewAction(
      ORG,
      "deal",
      VIEW,
      null,
      form({ f: '{"match":"all"}', pipeline: "p1", view: "table", who: "me", nope: "x", sort: "-created", columns: "[]", name: "x", scope: "org" }),
    );
    expect(result).toEqual({ ok: true, message: "התצוגה נשמרה." });
    expect(calls).toHaveLength(1);
    expect(calls[0].table).toBe("saved_views");
    expect(calls[0].patch).toEqual({ config: { filters: { f: '{"match":"all"}', pipeline: "p1", view: "table", who: "me" }, sort: "-created", columns: [] } });
    expect(calls[0].eqs).toEqual([
      ["organization_id", ORG],
      ["object_type", "deal"],
      ["id", VIEW],
    ]);
  });

  it("a sort that does not read is dropped, and malformed columns are kept as none", async () => {
    await updateViewAction(ORG, "lead", VIEW, null, form({ sort: "name),id.neq.(0", columns: "{bad" }));
    expect(calls[0].patch).toEqual({ config: { filters: {}, sort: null, columns: null } });
  });

  it("0 rows back = gone or not permitted", async () => {
    rows = [];
    expect(await updateViewAction(ORG, "lead", VIEW, null, form({}))).toMatchObject({ ok: false, message: NOT_FOUND_OR_FORBIDDEN });
  });

  it("an unknown list is refused before the database", async () => {
    expect(await updateViewAction(ORG, "nope" as never, VIEW, null, form({}))).toMatchObject({ ok: false });
    expect(calls).toHaveLength(0);
  });
});

describe("renaming a saved view", () => {
  it("writes only the name", async () => {
    expect(await renameViewAction(ORG, "contact", VIEW, null, form({ name: "  לקוחות חמים ", scope: "org", f: "x" }))).toEqual({ ok: true, message: "השם נשמר." });
    expect(calls[0].patch).toEqual({ name: "לקוחות חמים" });
  });

  it("an empty or too long name is refused before the database", async () => {
    expect(await renameViewAction(ORG, "contact", VIEW, null, form({ name: "  " }))).toMatchObject({ ok: false });
    expect(await renameViewAction(ORG, "contact", VIEW, null, form({ name: "א".repeat(81) }))).toMatchObject({ ok: false });
    expect(calls).toHaveLength(0);
  });

  it("0 rows back = gone or not permitted", async () => {
    rows = [];
    expect(await renameViewAction(ORG, "contact", VIEW, null, form({ name: "חדש" }))).toMatchObject({ ok: false, message: NOT_FOUND_OR_FORBIDDEN });
  });
});

describe("the database lets that update through", () => {
  it("clients may update saved_views, and the policy is the owner's or an admin's in a writable business", () => {
    const sql = latestMigrationText("saved_views_update") ?? "";
    expect(sql).toMatch(/grant select, insert, update, delete on public\.saved_views to authenticated/);
    expect(sql).toMatch(/create policy saved_views_update on public\.saved_views for update to authenticated\s+using \(app\.can_write\(organization_id\)\s+and \(owner_id = \(select auth\.uid\(\)\) or app\.is_admin\(organization_id\)\)\)/);
  });
});

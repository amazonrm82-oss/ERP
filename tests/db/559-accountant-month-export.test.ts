import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, pgError } from "./helpers";

afterAll(closePool);

/**
 * EXP-03 (migration accountant_month_export): public.log_list_export takes 'accountant_month': the export right, the cost
 * rights and the `expenses` key; an Excel file of one month; written to the audit log with the month and the rows per
 * sheet only.
 */
describe("the accountant's monthly file (EXP-03)", () => {
  let owner: { id: string };
  let member: { id: string };
  let granted: { id: string };
  let org: string;

  const log = (userId: string, filters: unknown, format = "xlsx", scope = "filtered") =>
    asUser(userId, (q) => q("select public.log_list_export($1, 'accountant_month', $2, 12, $3, $4::jsonb)", [org, format, scope, JSON.stringify(filters)]));
  const setKey = (on: boolean) =>
    asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || jsonb_build_object('expenses', $2::boolean) where organization_id = $1", [org, on]),
    );

  beforeAll(async () => {
    owner = await createUser("am-owner");
    org = await createOrg(owner.id, "עסק עם רואה חשבון");
    member = await addMember(org, owner.id, "member", "am-member");
    // a member who may export but does not see costs
    granted = await addMember(org, owner.id, "member", "am-export");
    await asUser(owner.id, (q) => q("select public.set_member_permissions($1, $2, $3)", [org, granted.id, ["export"]]));
    await setKey(true);
  });

  it("logs the month and the rows per sheet, nothing else", async () => {
    await log(owner.id, { month: "2026-11", sheets: { documents: 3, payments: 4, expenses: 5, other: 9 }, q: "secret" });
    const entry = (
      await asAdmin((q) =>
        q<{ entity_type: string; changes: Record<string, unknown> }>(
          "select entity_type, changes from public.audit_log where organization_id = $1 and action = 'export' order by created_at desc limit 1",
          [org],
        ),
      )
    ).rows[0];
    expect(entry.entity_type).toBe("accountant_month");
    expect(entry.changes).toEqual({ format: "xlsx", rows: 12, scope: "filtered", month: "2026-11", sheets: { documents: 3, payments: 4, expenses: 5 } });
  });

  it("refuses a bad month, a CSV or a selection", async () => {
    expect((await pgError(log(owner.id, { month: "2026-13" }))).code).toBe("22023");
    expect((await pgError(log(owner.id, {}))).code).toBe("22023");
    expect((await pgError(log(owner.id, { month: "2026-11" }, "csv"))).code).toBe("22023");
    expect((await pgError(log(owner.id, { month: "2026-11" }, "xlsx", "selected"))).code).toBe("22023");
  });

  it("needs the export right and the cost rights", async () => {
    expect((await pgError(log(member.id, { month: "2026-11" }))).code).toBe("42501");
    expect((await pgError(log(granted.id, { month: "2026-11" }))).code).toBe("42501");
  });

  it("needs the expenses key", async () => {
    await setKey(false);
    expect((await pgError(log(owner.id, { month: "2026-11" }))).hint).toBe("feature:expenses");
    await setKey(true);
  });

  it("the other exports are unchanged", async () => {
    await asUser(owner.id, (q) => q("select public.log_list_export($1, 'lead', 'csv', 1, 'filtered', '{}'::jsonb)", [org]));
    expect((await pgError(asUser(owner.id, (q) => q("select public.log_list_export($1, 'nothing', 'csv', 1, 'filtered', '{}'::jsonb)", [org])))).code).toBe("22023");
  });
});

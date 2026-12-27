import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, defaultPipeline, pgError, type Query } from "./helpers";

afterAll(closePool);

/**
 * PRJ-06 (owner (906) ב, (903) ג; migration project_budget): budget vs actual of a project. Hours the caller reads, their
 * worth at the project's rate, the project's expenses only with cost rights, and the deal's amount as what was sold.
 */
type U = { id: string; email: string };
type Budget = Record<string, unknown>;

async function one<R extends Record<string, unknown>>(q: Query, sql: string, params: unknown[] = []): Promise<R> {
  return (await q<R>(sql, params)).rows[0];
}

describe("project budget vs actual (PRJ-06)", () => {
  let owner: U;
  let member: U;
  let other: U;
  let org: string;
  let stranger: U;
  let project: string;

  const FEATURES = JSON.stringify({ projects: true, time_tracking: true, expenses: true });
  const budget = (userId: string) => asUser(userId, async (q) => (await one<{ b: Budget }>(q, "select public.project_budget($1, $2) as b", [org, project])).b);

  beforeAll(async () => {
    owner = await createUser("prjbud-owner");
    org = await createOrg(owner.id, "עסק תקציב");
    member = await addMember(org, owner.id, "member", "prjbud-member");
    other = await addMember(org, owner.id, "member", "prjbud-other");
    stranger = await createUser("prjbud-stranger");
    await createOrg(stranger.id, "עסק זר");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, FEATURES]);
    });
    const pipe = await defaultPipeline(org);
    const won = pipe.stages.find((s) => s.kind === "won")!.id;
    const deal = await asUser(member.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, amount_agorot) values ($1, 'שיפוץ מטבח', $2, $3, 1000000) returning id", [org, pipe.pipelineId, won])).id,
    );
    project = await asUser(member.id, async (q) => (await one<{ id: string }>(q, "select public.project_create($1, null, $2, null) as id", [org, deal])).id);
  });

  it("keeps the budget and the hourly rate, under the projects rules", async () => {
    await asUser(member.id, (q) => q("update public.projects set budget_hours = 10, budget_agorot = 500000, hourly_rate_agorot = 20000 where id = $1", [project]));
    expect((await pgError(asUser(member.id, (q) => q("update public.projects set budget_hours = 0 where id = $1", [project])))).code).toBe("23514");
    const b = await budget(member.id);
    expect(b).toMatchObject({ allowed: true, budget_hours: 10, budget_agorot: 500000, hourly_rate_agorot: 20000, minutes: 0, sold_agorot: 1000000 });
  });

  it("counts the hours the caller reads, their worth, and says when it is partial", async () => {
    await asUser(member.id, (q) => q("insert into public.time_entries (organization_id, user_id, project_id, minutes, billable) values ($1, $2, $3, 90, true)", [org, member.id, project]));
    await asUser(owner.id, (q) => q("insert into public.time_entries (organization_id, user_id, project_id, minutes) values ($1, $2, $3, 30)", [org, other.id, project]));
    const mine = await budget(member.id);
    // the member reads only their own hours: partial, so no worth
    expect(mine).toMatchObject({ minutes: 90, billable_minutes: 90, hours_partial: true, hours_worth_agorot: null });
    const all = await budget(owner.id);
    expect(all).toMatchObject({ minutes: 120, hours_partial: false, hours_worth_agorot: 40000 });
  });

  it("shows the project's expenses only to whoever sees costs", async () => {
    await asUser(owner.id, (q) =>
      q("insert into public.expenses (organization_id, spent_on, amount_agorot, vat_agorot, supplier_name, project_id) values ($1, current_date, 11800, 1800, 'ספק', $2)", [org, project]),
    );
    expect(await budget(owner.id)).toMatchObject({ costs_shown: true, expenses_agorot: 10000, expense_count: 1 });
    expect(await budget(member.id)).toMatchObject({ costs_shown: false, expenses_agorot: null, expense_count: null });
  });

  it("an expense links only a project its writer reads", async () => {
    const hidden = await asUser(other.id, async (q) => (await one<{ id: string }>(q, "insert into public.projects (organization_id, name) values ($1, 'פרטי') returning id", [org])).id);
    await asAdmin((q) => q("update public.organizations set record_visibility = 'own' where id = $1", [org]));
    // a manager sees costs but, outside every team, does not read the member's project: refused
    const manager = await addMember(org, owner.id, "manager", "prjbud-manager");
    expect(
      (await pgError(asUser(manager.id, (q) =>
        q("insert into public.expenses (organization_id, spent_on, amount_agorot, supplier_name, project_id) values ($1, current_date, 100, 'ספק', $2)", [org, hidden])))).hint,
    ).toBe("expense:project");
    // the owner reads every project: allowed; a stranger's project id is refused by the foreign key
    expect(
      await asUser(owner.id, async (q) =>
        (await q("insert into public.expenses (organization_id, spent_on, amount_agorot, supplier_name, project_id) values ($1, current_date, 100, 'ספק', $2)", [org, hidden])).rowCount),
    ).toBe(1);
    // the budget of a project the caller does not read is not allowed
    expect(await asUser(member.id, async (q) => (await one<{ b: Budget }>(q, "select public.project_budget($1, $2) as b", [org, hidden])).b)).toEqual({ allowed: false });
    expect(await asUser(stranger.id, async (q) => (await one<{ b: Budget }>(q, "select public.project_budget($1, $2) as b", [org, project])).b)).toEqual({ allowed: false });
    await asAdmin((q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
  });

  it("a new project link on an expense needs the projects key", async () => {
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ projects: false, expenses: true })]));
    expect(
      (await pgError(asUser(owner.id, (q) =>
        q("insert into public.expenses (organization_id, spent_on, amount_agorot, supplier_name, project_id) values ($1, current_date, 100, 'ספק', $2)", [org, project])))).hint,
    ).toBe("feature:projects");
    // an expense without a project is unaffected
    expect(await asUser(owner.id, async (q) => (await q("insert into public.expenses (organization_id, spent_on, amount_agorot, supplier_name) values ($1, current_date, 100, 'ספק')", [org])).rowCount)).toBe(1);
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, FEATURES]));
  });
});

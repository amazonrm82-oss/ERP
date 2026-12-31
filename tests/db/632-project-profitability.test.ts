import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, defaultPipeline, type Query } from "./helpers";

afterAll(closePool);

/**
 * EXP-02 (migration project_profitability): a project's revenue (its deal's, by deal profitability's rule), less the
 * product costs (kept line costs), less the expenses linked to the project (the budget card's set). Only with cost
 * rights and the `projects` and `expenses` keys; a deal the caller does not read gives no profit; nothing of another
 * business.
 */
type U = { id: string; email: string };
type Profit = Record<string, unknown>;

async function one<R extends Record<string, unknown>>(q: Query, sql: string, params: unknown[] = []): Promise<R> {
  return (await q<R>(sql, params)).rows[0];
}

describe("project profitability (EXP-02)", () => {
  let owner: U, admin: U, member: U, manager: U, stranger: U;
  let org: string, otherOrg: string;
  let deal: string, project: string, bare: string, otherProject: string, strangerProject: string;

  const FEATURES = JSON.stringify({ projects: true, time_tracking: true, expenses: true, products: true });
  const profit = (u: U, p: string, forOrg = org) =>
    asUser(u.id, async (q) => (await one<{ r: Profit }>(q, "select public.project_profitability($1, $2) as r", [forOrg, p])).r);

  beforeAll(async () => {
    owner = await createUser("prjprof-owner");
    org = await createOrg(owner.id, "עסק רווחיות");
    admin = await addMember(org, owner.id, "admin", "prjprof-admin");
    member = await addMember(org, owner.id, "member", "prjprof-member");
    manager = await addMember(org, owner.id, "manager", "prjprof-manager");
    stranger = await createUser("prjprof-stranger");
    otherOrg = await createOrg(stranger.id, "עסק זר");
    await asAdmin(async (q) => {
      await q("update public.subscriptions set feature_overrides = $2 where organization_id = any ($1)", [[org, otherOrg], FEATURES]);
      await q("update public.org_document_settings set vat_status = 'licensed' where organization_id = $1", [org]);
    });
    const pipe = await defaultPipeline(org);
    const won = pipe.stages.find((s) => s.kind === "won")!.id;
    deal = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id, owner_id) values ($1, 'פרויקט שיפוץ', $2, $3, $4) returning id", [org, pipe.pipelineId, won, member.id])).id,
    );
    // two lines: 2 x 300 (cost 120 each) and a free line of 400 with no cost; prices before VAT
    await asUser(owner.id, async (q) => {
      const product = (await one<{ id: string }>(q, "insert into public.products (organization_id, name, price_agorot, vat_kind, price_includes_vat) values ($1, 'חומר', 30000, 'taxable', false) returning id", [org])).id;
      await q("insert into public.product_costs (organization_id, product_id, cost_agorot) values ($1, $2, 12000)", [org, product]);
      await q(
        "insert into public.deal_lines (organization_id, deal_id, product_id, description, quantity, unit_price_agorot, price_source) values ($1, $2, $3, 'חומר', 2, 30000, 'product')",
        [org, deal, product],
      );
      await q("insert into public.deal_lines (organization_id, deal_id, description, quantity, unit_price_agorot) values ($1, $2, 'עבודה', 1, 40000)", [org, deal]);
    });
    project = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "select public.project_create($1, null, $2, null) as id", [org, deal])).id);
    bare = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.projects (organization_id, name, owner_id) values ($1, 'בלי עסקה', $2) returning id", [org, member.id])).id);
    otherProject = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "insert into public.projects (organization_id, name, deal_id) values ($1, 'פרויקט אחר', $2) returning id", [org, deal])).id);
    // expenses: on the project 11,800 (VAT 1,800), on the deal with no project 5,900 (VAT 900), on the deal and the other
    // project 2,000 (belongs to the other project), and one on the project-less project
    await asUser(owner.id, async (q) => {
      await q("insert into public.expenses (organization_id, spent_on, amount_agorot, vat_agorot, supplier_name, project_id) values ($1, current_date, 11800, 1800, 'ספק', $2)", [org, project]);
      await q("insert into public.expenses (organization_id, spent_on, amount_agorot, vat_agorot, supplier_name, deal_id) values ($1, current_date, 5900, 900, 'ספק', $2)", [org, deal]);
      await q(
        "insert into public.expenses (organization_id, spent_on, amount_agorot, vat_agorot, supplier_name, deal_id, project_id) values ($1, current_date, 2000, 0, 'ספק', $2, $3)",
        [org, deal, otherProject],
      );
      await q("insert into public.expenses (organization_id, spent_on, amount_agorot, vat_agorot, supplier_name, project_id) values ($1, current_date, 3000, 0, 'ספק', $2)", [org, bare]);
    });
    strangerProject = await asUser(stranger.id, async (q) => (await one<{ id: string }>(q, "insert into public.projects (organization_id, name) values ($1, 'זר') returning id", [otherOrg])).id);
  });

  it("revenue less product cost less the project's own expenses (as the budget card), before VAT", async () => {
    for (const u of [owner, admin]) {
      const r = await profit(u, project);
      // the deal's expense with no project is not the project's: only project_id counts
      expect(r).toMatchObject({
        allowed: true,
        project_id: project,
        deal_id: deal,
        revenue: 100000,
        revenue_source: "lines",
        lines: 2,
        costed_lines: 1,
        product_cost: 24000,
        expenses: 10000,
        expense_count: 1,
        profit: 66000,
        margin_bp: 6600,
      });
    }
    // the same with the deal's only project: still project_id alone, whoever looks
    await asAdmin((q) => q("update public.projects set deal_id = null where id = $1", [otherProject]));
    expect(await profit(owner, project)).toMatchObject({ expenses: 10000, expense_count: 1, profit: 66000 });
    await asAdmin((q) => q("update public.projects set deal_id = $2 where id = $1", [otherProject, deal]));
    expect(await profit(owner, otherProject)).toMatchObject({ expenses: 2000, expense_count: 1, profit: 74000 });
    // the budget card counts the same expenses (before VAT)
    const budget = await asUser(owner.id, async (q) => (await one<{ b: Profit }>(q, "select public.project_budget($1, $2) as b", [org, project])).b);
    expect(budget).toMatchObject({ expenses_agorot: 10000, expense_count: 1 });
  });

  it("a deal with no value is not a project without a deal", async () => {
    const pipe = await defaultPipeline(org);
    const won = pipe.stages.find((s) => s.kind === "won")!.id;
    const empty = await asUser(owner.id, async (q) =>
      (await one<{ id: string }>(q, "insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'ריקה', $2, $3) returning id", [org, pipe.pipelineId, won])).id,
    );
    const p = await asUser(owner.id, async (q) => (await one<{ id: string }>(q, "select public.project_create($1, null, $2, null) as id", [org, empty])).id);
    // deals.amount_agorot is never null (default 0): an empty deal reads as its amount, 0, never as "no deal"
    expect(await profit(owner, p)).toMatchObject({ deal_id: empty, revenue: 0, revenue_source: "amount", profit: 0 });
  });

  it("a project without a deal has no revenue; its expenses are a loss", async () => {
    expect(await profit(owner, bare)).toMatchObject({ allowed: true, deal_id: null, revenue: 0, revenue_source: "no_deal", product_cost: 0, expenses: 3000, profit: -3000, margin_bp: null });
  });

  it("never without the cost rights or the keys", async () => {
    // a member reads the project-less project (owner) but does not see costs
    expect(await profit(member, bare)).toEqual({ allowed: false });
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ projects: true, products: true, expenses: false })]));
    expect(await profit(owner, project)).toEqual({ allowed: false });
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify({ projects: false, products: true, expenses: true })]));
    expect(await profit(owner, project)).toEqual({ allowed: false });
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, FEATURES]));
  });

  it("a deal the caller does not read gives no profit, only the expenses", async () => {
    await asAdmin(async (q) => {
      await q("update public.organizations set record_visibility = 'own' where id = $1", [org]);
      await q("update public.projects set owner_id = $2 where id = $1", [project, manager.id]);
    });
    // the manager sees costs and owns the project, but the deal is the member's and the manager leads no team
    const r = await profit(manager, project);
    expect(r).toMatchObject({ allowed: true, deal_id: null, revenue_source: "hidden", revenue: null, product_cost: null, profit: null, margin_bp: null });
    await asAdmin((q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
  });

  it("nothing of another business", async () => {
    expect(await profit(stranger, project)).toEqual({ allowed: false });
    expect(await profit(owner, strangerProject, otherOrg)).toEqual({ allowed: false });
    expect(await profit(owner, strangerProject)).toEqual({ allowed: false });
  });

  it("is invoker and granted to authenticated only", async () => {
    const r = await asAdmin(async (q) =>
      one<{ definer: boolean; anon: boolean; auth: boolean }>(
        q,
        `select prosecdef as definer,
                has_function_privilege('anon', 'public.project_profitability(uuid, uuid)', 'execute') as anon,
                has_function_privilege('authenticated', 'public.project_profitability(uuid, uuid)', 'execute') as auth
           from pg_proc where oid = 'public.project_profitability(uuid, uuid)'::regprocedure`,
      ),
    );
    expect(r).toEqual({ definer: false, anon: false, auth: true });
  });
});

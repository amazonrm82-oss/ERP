import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, defaultPipeline, pgError } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Line = {
  key: string;
  kind: string;
  id: string;
  amount_agorot: number;
  share_bp: number;
  revenue_agorot: number;
  basis_agorot?: number | null;
  rate_bp?: number | null;
  uncosted_lines?: number;
};
type Adjustment = { month: string; key: string; reason: string; amount_agorot: number };
type Statement = {
  status: string;
  plan: Record<string, unknown> | null;
  items: Line[];
  adjustments: Adjustment[];
  items_agorot: number;
  adjustments_agorot: number;
  total_agorot: number | null;
  costs_pending: boolean;
  costs_partial: boolean;
  may_approve: boolean;
  month_ended: boolean;
  costs_shown: boolean;
};

/**
 * CMS-01 .. CMS-05 (owner (902) ב: plan key `commissions`, off everywhere; (908) א: a rep sees their own, a team manager the
 * team's, owners and admins all): plans and their bases, product rules, splits, the monthly statement, approval and lock,
 * offsets of changes after approval.
 */
describe("commissions (CMS-01 .. CMS-05)", () => {
  let owner: U;
  let admin: U;
  let manager: U;
  let rep: U;
  let rep2: U;
  let viewer: U;
  let org: string;
  let team: string;
  let pipelineId: string;
  let openStage: string;
  let wonStage: string;
  let m1: string; // three months ago (first day), in the business's zone
  let m2: string; // two months ago
  let m3: string; // last month
  let current: string;

  const setFeatures = (features: Record<string, boolean>) =>
    asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [org, JSON.stringify(features)]));
  const plan = (userId: string, values: Record<string, unknown>) =>
    asUser(userId, async (q) => {
      const cols = Object.keys(values);
      const res = await q<{ id: string }>(
        `insert into public.commission_plans (organization_id, ${cols.join(", ")}) values ($1, ${cols.map((_, i) => `$${i + 2}`).join(", ")}) returning id`,
        [org, ...cols.map((c) => (c === "tiers" ? JSON.stringify(values[c]) : values[c]))],
      );
      return res.rows[0].id;
    });
  const assign = (userId: string, planId: string) =>
    asUser(owner.id, (q) =>
      q(
        `insert into public.commission_plan_members (organization_id, plan_id, user_id) values ($1, $2, $3)
         on conflict (organization_id, user_id) do update set plan_id = excluded.plan_id`,
        [org, planId, userId],
      ),
    );
  const deal = (ownerId: string, amount: number, closedOn: string, extra: { team?: string } = {}) =>
    asAdmin(async (q) =>
      (
        await q<{ id: string }>(
          `insert into public.deals (organization_id, name, amount_agorot, pipeline_id, stage_id, owner_id, team_id, closed_at)
           values ($1, 'עסקה', $2, $3, $4, $5, $6, ($7::date + time '12:00') at time zone 'Asia/Jerusalem') returning id`,
          [org, amount, pipelineId, wonStage, ownerId, extra.team ?? null, closedOn],
        )
      ).rows[0].id,
    );
  const statement = (userId: string, person: string, month: string) =>
    asUser(userId, async (q) => (await q<{ s: Statement }>("select public.commission_statement($1, $2, $3) as s", [org, person, month])).rows[0].s);
  const approve = (userId: string, person: string, month: string) =>
    asUser(userId, async (q) => (await q<{ r: { ok: boolean; reason?: string } }>("select public.commission_statement_approve($1, $2, $3) as r", [org, person, month])).rows[0].r);

  beforeAll(async () => {
    owner = await createUser("cms-owner");
    org = await createOrg(owner.id);
    admin = await addMember(org, owner.id, "admin", "cms-admin");
    manager = await addMember(org, owner.id, "manager", "cms-manager");
    rep = await addMember(org, owner.id, "member", "cms-rep");
    rep2 = await addMember(org, owner.id, "member", "cms-rep2");
    viewer = await addMember(org, owner.id, "viewer", "cms-viewer");
    const pipeline = await defaultPipeline(org);
    pipelineId = pipeline.pipelineId;
    openStage = pipeline.stages.find((s) => s.kind === "open")!.id;
    wonStage = pipeline.stages.find((s) => s.kind === "won")!.id;
    team = await asAdmin(async (q) => {
      const id = (await q<{ id: string }>("insert into public.teams (organization_id, name) values ($1, 'מכירות') returning id", [org])).rows[0].id;
      await q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, true), ($1, $2, $4, false)", [
        org,
        id,
        manager.id,
        rep.id,
      ]);
      return id;
    });
    const months = await asAdmin(
      async (q) =>
        (
          await q<{ m1: string; m2: string; m3: string; cur: string }>(
            `select to_char(d - interval '3 months', 'YYYY-MM-DD') as m1, to_char(d - interval '2 months', 'YYYY-MM-DD') as m2,
                    to_char(d - interval '1 month', 'YYYY-MM-DD') as m3, to_char(d, 'YYYY-MM-DD') as cur
               from (select date_trunc('month', now() at time zone 'Asia/Jerusalem') as d) x`,
          )
        ).rows[0],
    );
    ({ m1, m2, m3 } = months);
    current = months.cur;
    await asAdmin((q) => q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed') on conflict (organization_id) do update set vat_status = 'licensed'", [org]));
  });

  it("the key is pro and up (owner (967) ג), off in the fallback; nothing is written without it", async () => {
    const rows = await asAdmin(async (q) => (await q<{ key: string; on: boolean | null }>("select key, (features ->> 'commissions')::boolean as on from public.plans")).rows);
    const expected: Record<string, boolean> = { free: false, personal: false, basic: false, pro: true, business: true };
    for (const row of rows) expect(row.on, row.key).toBe(expected[row.key]);
    expect(await asAdmin(async (q) => (await q<{ f: boolean }>("select (app.plan_key_defaults() -> 'features' ->> 'commissions')::boolean as f")).rows[0].f)).toBe(false);
    await setFeatures({ commissions: false });
    expect((await pgError(plan(owner.id, { name: "בסיס", basis: "won_deal", kind: "percent_revenue", rate_bp: 1000 }))).hint).toBe("feature:commissions");
    await setFeatures({ commissions: true, products: true, documents: true, payments: true });
  });

  it("plans: owners and admins only, the shape is checked, rules fit only percent plans of won deals", async () => {
    // profit and a fixed amount live only on won deals
    expect((await pgError(plan(owner.id, { name: "רווח", basis: "payment", kind: "percent_profit", rate_bp: 1000 }))).code).toBe("23514");
    expect((await pgError(plan(owner.id, { name: "קבוע", basis: "won_deal", kind: "fixed_per_deal", rate_bp: 1000 }))).code).toBe("23514");
    // tiers: the first step from 0, rising
    expect((await pgError(plan(owner.id, { name: "מדרגות", basis: "document", kind: "tiers", tiers: [{ from_agorot: 100, rate_bp: 100 }] }))).code).toBe("23514");
    // a member and a manager write no plan
    expect((await pgError(plan(rep.id, { name: "שלי", basis: "won_deal", kind: "percent_revenue", rate_bp: 5000 }))).code).toBe("42501");
    expect((await pgError(plan(manager.id, { name: "של מנהל", basis: "won_deal", kind: "percent_revenue", rate_bp: 5000 }))).code).toBe("42501");
    const tiers = await plan(admin.id, { name: "מדרגות", basis: "document", kind: "tiers", tiers: [{ from_agorot: 0, rate_bp: 100 }, { from_agorot: 50000, rate_bp: 500 }] });
    expect((await pgError(asUser(owner.id, (q) => q("insert into public.commission_plan_rules (organization_id, plan_id, category_id, rate_bp) select $1, $2, id, 100 from public.product_categories where organization_id = $1 limit 1", [org, tiers])))).hint).toBe("commission_rule:plan_kind");
    // a rep reads no plan
    expect(await asUser(rep.id, async (q) => (await q("select id from public.commission_plans where organization_id = $1", [org])).rowCount)).toBe(0);
    expect(await asUser(admin.id, async (q) => (await q("select id from public.commission_plans where organization_id = $1", [org])).rowCount)).toBe(1);
    // a viewer is never on a plan
    expect((await pgError(assign(viewer.id, tiers))).hint).toBe("commission_member:member");
  });

  it("revenue of won deals, with a split (CMS-03); each person sees only what (908) א allows", async () => {
    const tenPercent = await plan(owner.id, { name: "עשרה אחוז", basis: "won_deal", kind: "percent_revenue", rate_bp: 1000 });
    await assign(rep.id, tenPercent);
    await assign(rep2.id, tenPercent);
    const d = await deal(rep.id, 100000, m1, { team });
    // a member does not split, nor (owner (931) ב) the team's manager; owners and admins do; the shares never pass 100%
    expect((await pgError(asUser(rep2.id, (q) => q("insert into public.commission_splits (organization_id, deal_id, user_id, share_bp) values ($1, $2, $3, 3000)", [org, d, rep2.id]))))).toMatchObject({ code: "42501" });
    expect((await pgError(asUser(manager.id, (q) => q("insert into public.commission_splits (organization_id, deal_id, user_id, share_bp) values ($1, $2, $3, 3000)", [org, d, rep2.id]))))).toMatchObject({ code: "42501" });
    await asUser(admin.id, (q) => q("insert into public.commission_splits (organization_id, deal_id, user_id, share_bp) values ($1, $2, $3, 3000)", [org, d, rep2.id]));
    // the manager reads the split but neither changes nor removes it
    expect(await asUser(manager.id, async (q) => (await q("update public.commission_splits set share_bp = 2000 where deal_id = $1", [d])).rowCount)).toBe(0);
    expect(await asUser(manager.id, async (q) => (await q("delete from public.commission_splits where deal_id = $1", [d])).rowCount)).toBe(0);
    expect((await pgError(asUser(owner.id, (q) => q("insert into public.commission_splits (organization_id, deal_id, user_id, share_bp) values ($1, $2, $3, 8000)", [org, d, admin.id])))).hint).toBe("commission_split:over");
    expect((await pgError(asUser(owner.id, (q) => q("insert into public.commission_splits (organization_id, deal_id, user_id, share_bp) values ($1, $2, $3, 100)", [org, d, viewer.id])))).hint).toBe("commission_split:member");
    // the split's person and the team's manager read it; the deal's owner (a member) does not see a colleague's share
    expect(await asUser(rep2.id, async (q) => (await q("select id from public.commission_splits where deal_id = $1", [d])).rowCount)).toBe(1);
    expect(await asUser(manager.id, async (q) => (await q("select id from public.commission_splits where deal_id = $1", [d])).rowCount)).toBe(1);
    expect(await asUser(rep.id, async (q) => (await q("select id from public.commission_splits where deal_id = $1", [d])).rowCount)).toBe(0);

    const mine = await statement(rep.id, rep.id, m1);
    expect(mine.status).toBe("open");
    expect(mine.items).toHaveLength(1);
    expect(mine.items[0]).toMatchObject({ kind: "deal", share_bp: 7000, revenue_agorot: 100000, rate_bp: 1000, amount_agorot: 7000 });
    expect(mine.total_agorot).toBe(7000);
    expect((await statement(owner.id, rep2.id, m1)).items[0]).toMatchObject({ share_bp: 3000, amount_agorot: 3000 });
    // a rep never sees a colleague's; the manager sees the team's (rep) but not rep2, who is in no team they manage
    expect((await pgError(statement(rep.id, rep2.id, m1))).code).toBe("42501");
    expect((await statement(manager.id, rep.id, m1)).total_agorot).toBe(7000);
    expect((await pgError(statement(manager.id, rep2.id, m1))).code).toBe("42501");
    // the overview: a rep only themselves
    const overview = await asUser(rep.id, async (q) => (await q<{ o: { user_id: string }[] }>("select public.commission_overview($1, $2) as o", [org, m1])).rows[0].o);
    expect(overview.map((o) => o.user_id)).toEqual([rep.id]);
    const all = await asUser(owner.id, async (q) => (await q<{ o: { user_id: string; total_agorot: number }[] }>("select public.commission_overview($1, $2) as o", [org, m1])).rows[0].o);
    expect(all.map((o) => o.user_id).sort()).toEqual([rep.id, rep2.id].sort());
  });

  it("approval locks the month; a change afterwards is an offset in the next open month (CMS-04, CMS-05)", async () => {
    // a rep never approves, a manager never their own, and not a month that has not ended
    expect((await pgError(approve(rep.id, rep.id, m1))).code).toBe("42501");
    expect((await pgError(approve(manager.id, rep.id, current))).hint).toBe("commission:month_open");
    expect((await approve(manager.id, rep.id, m1)).ok).toBe(true);
    expect((await approve(owner.id, rep.id, m1)).reason).toBe("approved");
    const locked = await statement(rep.id, rep.id, m1);
    expect(locked).toMatchObject({ status: "approved", total_agorot: 7000 });
    // no client writes a statement
    expect((await pgError(asUser(owner.id, (q) => q("update public.commission_statements set total_agorot = 1 where organization_id = $1", [org])))).code).toBe("42501");
    // the rep reads the totals of their own row, not the lines or the plan
    expect((await pgError(asUser(rep.id, (q) => q("select items from public.commission_statements where organization_id = $1", [org])))).code).toBe("42501");
    expect(await asUser(rep.id, async (q) => (await q("select total_agorot from public.commission_statements where organization_id = $1", [org])).rowCount)).toBe(1);
    expect(await asUser(rep2.id, async (q) => (await q("select total_agorot from public.commission_statements where organization_id = $1", [org])).rowCount)).toBe(0);
    // the approval is in the audit log with totals only
    const audit = await asAdmin(async (q) => (await q<{ changes: Record<string, unknown> }>("select changes from public.audit_log where organization_id = $1 and action = 'commission_approve'", [org])).rows);
    expect(audit).toHaveLength(1);
    expect(Object.keys(audit[0].changes).sort()).toEqual(["month", "total_agorot", "user_id"]);

    // a plan change after approval reopens nothing
    await asUser(owner.id, (q) => q("update public.commission_plans set rate_bp = 2000 where organization_id = $1 and name = 'עשרה אחוז'", [org]));
    expect((await statement(rep.id, rep.id, m2)).adjustments).toEqual([]);
    expect((await statement(rep.id, rep.id, m1)).total_agorot).toBe(7000);

    // the deal goes to the bin after approval: offset -7000 in the next open month, worked out with the approved plan
    await asAdmin((q) => q("update public.deals set deleted_at = now() where organization_id = $1 and owner_id = $2", [org, rep.id]));
    const next = await statement(rep.id, rep.id, m2);
    expect(next.adjustments).toHaveLength(1);
    expect(next.adjustments[0]).toMatchObject({ month: m1, reason: "removed", amount_agorot: -7000 });
    expect(next.total_agorot).toBe(-7000);
    // the month after is not reached while m2 is open
    expect((await statement(rep.id, rep.id, m3)).adjustments).toEqual([]);
    // once m2 is approved it carries the offset, and m3 does not take it again
    expect((await approve(owner.id, rep.id, m2)).ok).toBe(true);
    expect((await statement(rep.id, rep.id, m2)).adjustments_agorot).toBe(-7000);
    expect((await statement(rep.id, rep.id, m3)).adjustments).toEqual([]);
    // the deal comes back: +7000 for m1 lands in m3
    await asAdmin((q) => q("update public.deals set deleted_at = null where organization_id = $1 and owner_id = $2", [org, rep.id]));
    const back = await statement(rep.id, rep.id, m3);
    expect(back.adjustments).toEqual([expect.objectContaining({ month: m1, reason: "changed", amount_agorot: 7000 })]);
  });

  it("percent of profit: amounts only for a caller without cost rights", async () => {
    const profit = await plan(owner.id, { name: "רווח", basis: "won_deal", kind: "percent_profit", rate_bp: 2000 });
    const viewerOfCosts = await addMember(org, owner.id, "member", "cms-profit-rep");
    await assign(viewerOfCosts.id, profit);
    const d = await deal(viewerOfCosts.id, 0, m3);
    await asAdmin(async (q) => {
      const line = (
        await q<{ id: string }>(
          "insert into public.deal_lines (organization_id, deal_id, description, quantity, unit_price_agorot, price_includes_vat) values ($1, $2, 'שירות', 2, 10000, false) returning id",
          [org, d],
        )
      ).rows[0].id;
      await q("insert into public.deal_line_costs (organization_id, deal_line_id, cost_agorot) values ($1, $2, 4000)", [org, line]);
      // an uncosted line is left out and counted
      await q("insert into public.deal_lines (organization_id, deal_id, description, quantity, unit_price_agorot, price_includes_vat) values ($1, $2, 'עוד', 1, 5000, false)", [org, d]);
    });
    // revenue 25,000 (lines), profit of the costed line 20,000 - 8,000 = 12,000, 20% = 2,400
    const forOwner = await statement(owner.id, viewerOfCosts.id, m3);
    expect(forOwner.costs_shown).toBe(true);
    expect(forOwner.items[0]).toMatchObject({ revenue_agorot: 25000, basis_agorot: 12000, rate_bp: 2000, amount_agorot: 2400, uncosted_lines: 1 });
    // the rep may not read costs: no live amount, no profit, no rate (test 120: nothing reads costs for them)
    const forRep = await statement(viewerOfCosts.id, viewerOfCosts.id, m3);
    expect(forRep).toMatchObject({ costs_shown: false, costs_pending: true, total_agorot: null });
    expect(forRep.items[0]).not.toHaveProperty("amount_agorot");
    expect(forRep.items[0]).not.toHaveProperty("basis_agorot");
    expect(forRep.items[0]).not.toHaveProperty("rate_bp");
    expect(forRep.plan).not.toHaveProperty("rate_bp");
    // the owner (cost rights) approves; the rep then reads the stored amount, still without the profit or the rate
    expect((await approve(owner.id, viewerOfCosts.id, m3)).ok).toBe(true);
    const approved = await statement(viewerOfCosts.id, viewerOfCosts.id, m3);
    expect(approved).toMatchObject({ status: "approved", costs_pending: false, total_agorot: 2400 });
    expect(approved.items[0].amount_agorot).toBe(2400);
    expect(approved.items[0]).not.toHaveProperty("basis_agorot");
    expect(approved.items[0]).not.toHaveProperty("rate_bp");
    expect(approved.plan).not.toHaveProperty("rate_bp");
    expect((await statement(owner.id, viewerOfCosts.id, m3)).items[0]).toMatchObject({ basis_agorot: 12000, rate_bp: 2000 });
  });

  it("documents with tiers: a credit invoice is negative in its own month; payments with a refund (CMS-02, CMS-05)", async () => {
    const tiers = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.commission_plans where organization_id = $1 and name = 'מדרגות'", [org])).rows[0].id);
    const docRep = await addMember(org, owner.id, "member", "cms-doc-rep");
    await assign(docRep.id, tiers);
    const contact = await asAdmin(
      async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'לקוחה', $2) returning id", [org, docRep.id])).rows[0].id,
    );
    await asAdmin(async (q) => {
      await q("insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot, net_agorot, vat_agorot, doc_date) values ($1, $2, 'tax_invoice', 'T-1', 70200, 60000, 10200, $3)", [org, contact, m3]);
      await q("insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot, doc_date) values ($1, $2, 'receipt', 'R-1', 99999, $3)", [org, contact, m3]);
      await q("insert into public.accounting_documents (organization_id, contact_id, doc_type, number, amount_agorot, net_agorot, vat_agorot, doc_date) values ($1, $2, 'credit_invoice', 'C-1', 11700, 10000, 1700, $3)", [org, contact, current]);
    });
    // 60,000 before VAT reached the 50,000 step: 5% = 3,000; a receipt is no basis
    const m = await statement(owner.id, docRep.id, m3);
    expect(m.items.map((i) => [i.kind, i.amount_agorot, i.rate_bp])).toEqual([["document", 3000, 500]]);
    const credit = await statement(owner.id, docRep.id, current);
    expect(credit.items.map((i) => [i.revenue_agorot, i.amount_agorot, i.rate_bp])).toEqual([[-10000, -100, 100]]);

    const pay = await plan(owner.id, { name: "תשלומים", basis: "payment", kind: "percent_revenue", rate_bp: 500 });
    const payRep = await addMember(org, owner.id, "member", "cms-pay-rep");
    await assign(payRep.id, pay);
    const payContact = await asAdmin(
      async (q) => (await q<{ id: string }>("insert into public.contacts (organization_id, first_name, owner_id) values ($1, 'משלם', $2) returning id", [org, payRep.id])).rows[0].id,
    );
    const payment = await asAdmin(
      async (q) =>
        (await q<{ id: string }>("insert into public.payments (organization_id, contact_id, amount_agorot, method, paid_on) values ($1, $2, 20000, 'cash', $3) returning id", [org, payContact, m3])).rows[0].id,
    );
    await asAdmin((q) => q("insert into public.payment_refunds (organization_id, payment_id, amount_agorot, method, refunded_on) values ($1, $2, 4000, 'cash', $3)", [org, payment, current]));
    expect((await statement(owner.id, payRep.id, m3)).items.map((i) => [i.kind, i.amount_agorot])).toEqual([["payment", 1000]]);
    expect((await statement(owner.id, payRep.id, current)).items.map((i) => [i.kind, i.amount_agorot])).toEqual([["refund", -200]]);
  });

  it("review probe: a profit month is never priced with only the costs the approver reads (team visibility, a split)", async () => {
    await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'team' where id = $1", [org]));
    try {
      const profit = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.commission_plans where organization_id = $1 and name = 'רווח'", [org])).rows[0].id);
      // repA is in the manager's team; the deal belongs to repB, outside every team the manager manages
      const repA = await addMember(org, owner.id, "member", "cms-probe-a");
      const repB = await addMember(org, owner.id, "member", "cms-probe-b");
      await asAdmin((q) => q("insert into public.team_members (organization_id, team_id, user_id, is_manager) values ($1, $2, $3, false)", [org, team, repA.id]));
      await assign(repA.id, profit);
      const d = await deal(repB.id, 0, m2);
      await asAdmin(async (q) => {
        const line = (
          await q<{ id: string }>(
            "insert into public.deal_lines (organization_id, deal_id, description, quantity, unit_price_agorot, price_includes_vat) values ($1, $2, 'שירות', 1, 30000, false) returning id",
            [org, d],
          )
        ).rows[0].id;
        await q("insert into public.deal_line_costs (organization_id, deal_line_id, cost_agorot) values ($1, $2, 5000)", [org, line]);
      });
      await asUser(owner.id, (q) => q("insert into public.commission_splits (organization_id, deal_id, user_id, share_bp) values ($1, $2, $3, 5000)", [org, d, repA.id]));
      // the manager may see repA's commissions and has cost rights, but does not read the deal
      expect(await asUser(manager.id, async (q) => (await q("select id from public.deals where id = $1", [d])).rowCount)).toBe(0);
      // profit 30,000 - 5,000 = 25,000; 20% = 5,000; repA's half = 2,500
      const forOwner = await statement(owner.id, repA.id, m2);
      expect(forOwner).toMatchObject({ costs_pending: false, total_agorot: 2500 });
      const forManager = await statement(manager.id, repA.id, m2);
      expect(forManager).toMatchObject({ costs_pending: true, costs_partial: true, total_agorot: null });
      expect((await pgError(approve(manager.id, repA.id, m2))).hint).toBe("commission:costs_partial");
      expect(await asAdmin(async (q) => (await q("select 1 from public.commission_statements where organization_id = $1 and user_id = $2", [org, repA.id])).rowCount)).toBe(0);
      // who sees the split: repA (their own), the manager (repA's commissions), the owner; not repB, the deal's owner
      const seen = (u: string) => asUser(u, async (q) => (await q("select id from public.commission_splits where deal_id = $1", [d])).rowCount);
      expect(await seen(repA.id)).toBe(1);
      expect(await seen(manager.id)).toBe(1);
      expect(await seen(owner.id)).toBe(1);
      expect(await seen(repB.id)).toBe(0);
      // the store judges the very lines whose costs were read: a stale set (a line added in between) is refused
      const stale = await pgError(
        asUser(owner.id, (q) => q("select app.commission_statement_store($1, $2, $3, '{}'::uuid[], '{}'::jsonb)", [org, repA.id, m2])),
      );
      expect(stale.hint).toBe("commission:changed");
      // the owner approves the full amount
      expect((await approve(owner.id, repA.id, m2)).ok).toBe(true);
      expect((await statement(owner.id, repA.id, m2)).total_agorot).toBe(2500);
    } finally {
      await asUser(owner.id, (q) => q("update public.organizations set record_visibility = 'org' where id = $1", [org]));
    }
  });

  it("a person who leaves: approved statements stay, and the split's cascade makes no offset on an approved month", async () => {
    const ten = await plan(owner.id, { name: "עזיבה", basis: "won_deal", kind: "percent_revenue", rate_bp: 1000 });
    const dealOwner = await addMember(org, owner.id, "member", "cms-leave-owner");
    const leaver = await addMember(org, owner.id, "member", "cms-leaver");
    await assign(dealOwner.id, ten);
    await assign(leaver.id, ten);
    const d = await deal(dealOwner.id, 100000, m2);
    await asUser(owner.id, (q) => q("insert into public.commission_splits (organization_id, deal_id, user_id, share_bp) values ($1, $2, $3, 4000)", [org, d, leaver.id]));
    expect((await approve(owner.id, dealOwner.id, m2)).ok).toBe(true);
    expect((await approve(owner.id, leaver.id, m2)).ok).toBe(true);
    expect((await statement(owner.id, dealOwner.id, m2)).total_agorot).toBe(6000);
    await asAdmin((q) => q("delete from public.memberships where organization_id = $1 and user_id = $2", [org, leaver.id]));
    // the split went with the membership; the locked statements and the approval's audit entry stay
    expect(await asAdmin(async (q) => (await q("select 1 from public.commission_splits where deal_id = $1", [d])).rowCount)).toBe(0);
    expect(await asAdmin(async (q) => (await q("select 1 from public.commission_statements where organization_id = $1 and user_id = $2", [org, leaver.id])).rowCount)).toBe(1);
    expect((await statement(owner.id, leaver.id, m2))).toMatchObject({ status: "approved", total_agorot: 4000 });
    // judged with the shares stored with m2: the deal's owner gets no offset for the removed split
    expect((await statement(owner.id, dealOwner.id, m3)).adjustments).toEqual([]);
    // listed as someone who left
    const all = await asUser(owner.id, async (q) => (await q<{ o: { user_id: string; name: string }[] }>("select public.commission_overview($1, $2) as o", [org, m3])).rows[0].o);
    expect(all.find((o) => o.user_id === leaver.id)?.name).toBe("עובד שעזב");
  });

  it("without a current plan, offsets are still approved; binned deals count on no basis", async () => {
    const ten = await plan(owner.id, { name: "הוסרה", basis: "won_deal", kind: "percent_revenue", rate_bp: 1000 });
    const person = await addMember(org, owner.id, "member", "cms-noplan");
    await assign(person.id, ten);
    const d = await deal(person.id, 50000, m1);
    expect((await approve(owner.id, person.id, m1)).ok).toBe(true);
    await asUser(owner.id, (q) => q("delete from public.commission_plan_members where organization_id = $1 and user_id = $2", [org, person.id]));
    // nothing to approve without a plan and without offsets
    expect((await approve(owner.id, person.id, m2)).reason).toBe("no_plan");
    await asAdmin((q) => q("update public.deals set deleted_at = now() where organization_id = $1 and id = $2", [org, d]));
    const open = await statement(owner.id, person.id, m2);
    expect(open.plan).toBeNull();
    expect(open.adjustments).toEqual([expect.objectContaining({ month: m1, reason: "removed", amount_agorot: -5000 })]);
    expect((await approve(owner.id, person.id, m2)).ok).toBe(true);
    expect((await statement(owner.id, person.id, m2))).toMatchObject({ status: "approved", plan: null, total_agorot: -5000 });
    // m3 takes the offset again from nobody
    expect((await statement(owner.id, person.id, m3)).adjustments).toEqual([]);

    // a payment and a document on a deal in the bin count nowhere (as the deal itself)
    const pay = await asAdmin(async (q) => (await q<{ id: string }>("select id from public.commission_plans where organization_id = $1 and name = 'תשלומים'", [org])).rows[0].id);
    const payer = await addMember(org, owner.id, "member", "cms-bin-pay");
    await assign(payer.id, pay);
    const binDeal = await deal(payer.id, 20000, m3);
    await asAdmin((q) => q("insert into public.payments (organization_id, deal_id, amount_agorot, method, paid_on) values ($1, $2, 20000, 'cash', $3)", [org, binDeal, m3]));
    expect((await statement(owner.id, payer.id, m3)).items.map((i) => i.amount_agorot)).toEqual([1000]);
    await asAdmin((q) => q("update public.deals set deleted_at = now() where organization_id = $1 and id = $2", [org, binDeal]));
    expect((await statement(owner.id, payer.id, m3)).items).toEqual([]);
  });

  it("nobody approves their own statement while someone else could (a lone owner may)", async () => {
    const own = await plan(owner.id, { name: "של הבעלים", basis: "won_deal", kind: "percent_revenue", rate_bp: 1000 });
    await assign(owner.id, own);
    expect((await pgError(approve(owner.id, owner.id, m1))).hint).toBe("commission:approve");
    expect((await approve(admin.id, owner.id, m1)).ok).toBe(true);
    // a business with one owner and nobody else who approves
    const lone = await createUser("cms-lone");
    const loneOrg = await createOrg(lone.id);
    await asAdmin((q) => q("update public.subscriptions set feature_overrides = $2 where organization_id = $1", [loneOrg, JSON.stringify({ commissions: true })]));
    const lonePlan = await asUser(lone.id, async (q) => (await q<{ id: string }>("insert into public.commission_plans (organization_id, name, basis, kind, rate_bp) values ($1, 'שלי', 'won_deal', 'percent_revenue', 1000) returning id", [loneOrg])).rows[0].id);
    await asUser(lone.id, (q) => q("insert into public.commission_plan_members (organization_id, plan_id, user_id) values ($1, $2, $3)", [loneOrg, lonePlan, lone.id]));
    const ok = await asUser(lone.id, async (q) => (await q<{ r: { ok: boolean } }>("select public.commission_statement_approve($1, $2, $3) as r", [loneOrg, lone.id, m1])).rows[0].r);
    expect(ok.ok).toBe(true);
  });

  it("the export is logged; a member exports their own statement only", async () => {
    await asUser(rep.id, (q) => q("select public.commission_statement_export_log($1, $2, $3, 1, 'csv')", [org, rep.id, m1]));
    expect((await pgError(asUser(rep.id, (q) => q("select public.commission_statement_export_log($1, $2, $3, 1, 'csv')", [org, rep2.id, m1])))).code).toBe("42501");
    const logged = await asAdmin(
      async (q) => (await q<{ n: number }>("select count(*)::int as n from public.audit_log where organization_id = $1 and action = 'export' and entity_type = 'commission_statements'", [org])).rows[0].n,
    );
    expect(logged).toBe(1);
    // an outsider learns nothing
    const outsider = await createUser("cms-outsider");
    expect((await pgError(statement(outsider.id, rep.id, m1))).code).toBe("42501");
    expect(openStage).toBeTruthy();
  });
});

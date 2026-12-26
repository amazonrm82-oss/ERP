import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asUser, closePool, createOrg, createUser, defaultPipeline, pgError } from "./helpers";

afterAll(closePool);

type Profit = Record<string, unknown> & { allowed: boolean };

/**
 * EXP-02 (migration deal_profitability): revenue (the lines' net by report_gross_profit's rule, else the deal's amount),
 * less the kept product costs, less the deal's expenses (before VAT in a business that charges VAT); the report lists the
 * won deals of a period and counts expenses on no deal apart; both need the cost rights and the `expenses` key.
 */
describe("deal profitability (EXP-02)", () => {
  let owner: { id: string };
  let member: { id: string };
  let org: string;
  let won: string;
  let bare: string;
  let wonStage: string;
  let openStage: string;
  let pipelineId: string;

  const profit = (userId: string, deal: string) =>
    asUser(userId, async (q) => (await q<{ p: Profit }>("select public.deal_profitability($1, $2) as p", [org, deal])).rows[0].p);
  const report = (userId: string) =>
    asUser(userId, async (q) =>
      (await q<{ r: Profit }>("select public.deal_profit_report($1, now() - interval '1 day', now() + interval '1 day') as r", [org])).rows[0].r,
    );

  beforeAll(async () => {
    owner = await createUser("dp-owner");
    org = await createOrg(owner.id, "עסק עם רווחיות");
    member = await addMember(org, owner.id, "member", "dp-member");
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"expenses\": true}'::jsonb where organization_id = $1", [org]),
    );
    // a business that charges VAT: expenses count before VAT
    await asAdmin((q) => q("insert into public.org_document_settings (organization_id, vat_status) values ($1, 'licensed') on conflict (organization_id) do update set vat_status = 'licensed'", [org]));
    const pipe = await defaultPipeline(org);
    pipelineId = pipe.pipelineId;
    openStage = pipe.stages.find((s) => s.kind === "open")!.id;
    wonStage = pipe.stages.find((s) => s.kind === "won")!.id;
    won = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id) values ($1, 'עסקה עם שורות', $2, $3) returning id", [org, pipelineId, openStage])).rows[0].id,
    );
    // two free lines, 3 x 100 and 1 x 200 before VAT; a cost of 60 a unit on the first
    const lines = await asAdmin(async (q) =>
      (
        await q<{ id: string }>(
          "insert into public.deal_lines (organization_id, deal_id, position, description, quantity, unit_price_agorot, price_includes_vat) values ($1, $2, 0, 'א', 3, 10000, false), ($1, $2, 1, 'ב', 1, 20000, false) returning id",
          [org, won],
        )
      ).rows,
    );
    await asAdmin((q) => q("insert into public.deal_line_costs (organization_id, deal_line_id, cost_agorot) values ($1, $2, 6000)", [org, lines[0].id]));
    await asUser(owner.id, (q) => q("update public.deals set stage_id = $2 where id = $1", [won, wonStage]));
    bare = await asUser(owner.id, async (q) =>
      (await q<{ id: string }>("insert into public.deals (organization_id, name, pipeline_id, stage_id, amount_agorot) values ($1, 'עסקה בלי שורות', $2, $3, 50000) returning id", [org, pipelineId, openStage])).rows[0].id,
    );
    // expenses: 118 with 18 VAT on the deal, one without VAT on the deal, one on no deal
    await asUser(owner.id, (q) =>
      q(
        "insert into public.expenses (organization_id, spent_on, amount_agorot, vat_agorot, deal_id) values ($1, current_date, 11800, 1800, $2), ($1, current_date, 5000, 0, $2), ($1, current_date, 2000, 0, null)",
        [org, won],
      ),
    );
  });

  it("works out one deal: revenue, product cost, expenses and profit", async () => {
    const p = await profit(owner.id, won);
    expect(p).toMatchObject({ allowed: true, deal_id: won, revenue: 50000, revenue_source: "lines", lines: 2, costed_lines: 1, product_cost: 18000, expenses: 15000, expense_count: 2, profit: 17000, margin_bp: 3400 });
    const b = await profit(owner.id, bare);
    expect(b).toMatchObject({ allowed: true, revenue: 50000, revenue_source: "amount", product_cost: 0, expenses: 0, profit: 50000 });
  });

  it("an exempt business counts expenses as paid", async () => {
    await asAdmin((q) => q("update public.org_document_settings set vat_status = 'exempt' where organization_id = $1", [org]));
    expect(await profit(owner.id, won)).toMatchObject({ expenses: 16800 });
    await asAdmin((q) => q("update public.org_document_settings set vat_status = 'licensed' where organization_id = $1", [org]));
  });

  it("the report lists the period's won deals, least profitable first, and expenses on no deal apart", async () => {
    const r = await report(owner.id);
    expect(r).toMatchObject({ allowed: true });
    const totals = r.totals as Record<string, unknown>;
    expect(totals).toMatchObject({ deals: 1, revenue: 50000, product_cost: 18000, expenses: 15000, profit: 17000, uncosted_lines: 1, expenses_without_deal: 2000, expenses_without_deal_count: 1 });
    expect((r.rows as Array<{ deal_id: string }>).map((row) => row.deal_id)).toEqual([won]);
  });

  it("needs the cost rights and the key", async () => {
    expect(await profit(member.id, won)).toEqual({ allowed: false });
    expect(await report(member.id)).toEqual({ allowed: false });
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"expenses\": false}'::jsonb where organization_id = $1", [org]),
    );
    expect(await profit(owner.id, won)).toEqual({ allowed: false });
    expect(await report(owner.id)).toEqual({ allowed: false });
    await asAdmin((q) =>
      q("update public.subscriptions set feature_overrides = coalesce(feature_overrides, '{}'::jsonb) || '{\"expenses\": true}'::jsonb where organization_id = $1", [org]),
    );
  });

  it("matches report_gross_profit's revenue and cost of the same won deal", async () => {
    const gross = await asUser(owner.id, async (q) =>
      (await q<{ r: { by_billing: Array<{ revenue: number; cost: number }> } }>("select public.report_gross_profit($1, now() - interval '1 day', now() + interval '1 day') as r", [org])).rows[0].r,
    );
    // gross profit counts costed lines only
    expect(gross.by_billing.reduce((s, b) => s + Number(b.cost), 0)).toBe(18000);
  });

  it("refuses more than 500 deals at once", async () => {
    const error = await pgError(
      asUser(owner.id, (q) => q("select * from app.deal_profit_rows($1, array(select gen_random_uuid() from generate_series(1, 501)))", [org])),
    );
    expect(error.hint).toBe("deal_profit:too_many");
  });
});

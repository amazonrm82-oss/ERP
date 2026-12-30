import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asMfaUser, asUser, closePool, count, createOrg, createUser, insertLead, pgError } from "./helpers";

// ADM-07 (021434): cost per business against what it paid, with unit prices the platform owner sets (logged), read only
// through platform_* functions at aal2 (finance and the platform owner).

type Line = { quantity: number | null; cost_agorot: number | null };
type CostRow = {
  id: string; name: string; sms: Line; whatsapp: Line; ai: Line; storage: Line; cost_agorot: number; missing_prices: string[];
  paid_net_agorot: number; paid_total_agorot: number; invoices: number; pending_net_agorot: number; pending_invoices: number;
  margin_agorot: number;
};

const staffIds: string[] = [];
const makeStaff = (userId: string, role: string) => {
  staffIds.push(userId);
  return asAdmin((q) => q("insert into app.platform_staff (user_id, role) values ($1, $2) on conflict (user_id) do update set role = excluded.role", [userId, role]));
};

let owner: { id: string };
let support: { id: string };
let finance: { id: string };
let readonly: { id: string };
let alice: { id: string };
let bob: { id: string };
let orgA: string;
let orgB: string;

const thisMonth = () => asAdmin(async (q) => (await q<{ m: string }>("select ((now() at time zone 'Asia/Jerusalem')::date)::text as m")).rows[0].m);
const costs = (userId: string, month: string, org: string | null) =>
  asMfaUser(userId, async (q) =>
    (await q<{ c: { month: string; total: number; rows: CostRow[]; prices: Record<string, string | null> } }>("select public.platform_org_costs($1::date, $2, 500) as c", [month, org])).rows[0].c,
  );

beforeAll(async () => {
  owner = await createUser("adm07-owner");
  support = await createUser("adm07-support");
  finance = await createUser("adm07-finance");
  readonly = await createUser("adm07-readonly");
  await makeStaff(owner.id, "owner");
  await makeStaff(support.id, "support");
  await makeStaff(finance.id, "finance");
  await makeStaff(readonly.id, "readonly");
  alice = await createUser("adm07-alice");
  bob = await createUser("adm07-bob");
  orgA = await createOrg(alice.id, "עסק בריא");
  orgB = await createOrg(bob.id, "עסק שקט");
});

afterAll(async () => {
  await asAdmin(async (q) => {
    await q("update app.platform_unit_prices set price_agorot = null");
    await q("delete from app.platform_staff where user_id = any($1)", [staffIds]);
  });
  await closePool();
});

describe("ADM-07: cost against payment", () => {
  it("only the platform owner sets a unit price; it is logged; bad input is refused", async () => {
    const set = (who: string, key: string, price: number | null) => asMfaUser(who, (q) => q("select public.platform_set_unit_price($1, $2)", [key, price]));
    for (const who of [support.id, finance.id, readonly.id, alice.id]) expect((await pgError(set(who, "sms_segment", 5))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("select public.platform_set_unit_price('sms_segment', 5)")))).code).toBe("42501");
    expect((await pgError(set(owner.id, "fax_page", 5))).hint).toBe("unit_price:key");
    expect((await pgError(set(owner.id, "sms_segment", -1))).hint).toBe("unit_price:value");
    expect((await pgError(set(owner.id, "sms_segment", 1.00001))).hint).toBe("unit_price:value");
    await set(owner.id, "sms_segment", 4);
    await set(owner.id, "sms_segment", 5.5);
    await set(owner.id, "whatsapp_message", 30);
    await set(owner.id, "storage_gb_month", 100);
    await set(owner.id, "ai_credit", 2);
    await set(owner.id, "ai_credit", null);
    expect(
      await asAdmin((q) => count(q, "select 1 from app.platform_log where action = 'unit_price.set' and actor_id = $1 and details->>'key' = 'sms_segment' and (details->>'before')::numeric = 4 and (details->>'after')::numeric = 5.5", [owner.id])),
    ).toBe(1);
    type P = { key: string; price_agorot: number | null }[];
    const prices = await asMfaUser(finance.id, async (q) => (await q<{ p: P }>("select public.platform_unit_prices() as p")).rows[0].p);
    expect(prices.map((p) => [p.key, p.price_agorot === null ? null : Number(p.price_agorot)])).toEqual([
      ["sms_segment", 5.5], ["whatsapp_message", 30], ["ai_credit", null], ["storage_gb_month", 100],
    ]);
    for (const who of [support.id, readonly.id]) expect((await pgError(asMfaUser(who, (q) => q("select public.platform_unit_prices()")))).code).toBe("42501");
    // the table has no client grant
    for (const role of ["authenticated", "anon", "service_role"]) {
      expect(await asAdmin(async (q) => (await q<{ s: boolean }>("select has_table_privilege($1, 'app.platform_unit_prices', 'select') as s", [role])).rows[0].s)).toBe(false);
    }
  });

  it("counts SMS segments, WhatsApp messages and issued invoices of the month for each business; pending apart; one log line", async () => {
    const month = await thisMonth();
    const lead = await insertLead(alice.id, orgA, { full_name: "לקוח הודעה" });
    const leadB = await insertLead(bob.id, orgB, { full_name: "לקוח ב" });
    await asAdmin(async (q) => {
      await q("select app.sms_balance_move($1, 'grant', 300, null, 300, null, null)", [orgA]);
      const job = randomUUID();
      await q("select app.sms_balance_move($1, 'charge', -5, $2, null, null, null, 5)", [orgA, job]);
      await q("select app.sms_balance_move($1, 'refund', 2, $2, null, null, null)", [orgA, job]);
      await q("select app.sms_balance_move($1, 'verification', 0, $2, null, null, null, 1)", [orgA, randomUUID()]);
      await q("select app.sms_balance_move($1, 'grant', 300, null, 300, null, null)", [orgB]);
      await q("select app.sms_balance_move($1, 'charge', -7, $2, null, null, null, 7)", [orgB, randomUUID()]);
      await q(
        `insert into public.messages (organization_id, lead_id, channel, direction, status, provider, sent_at)
         values ($1, $2, 'whatsapp', 'outbound', 'delivered', 'meta', now()), ($1, $2, 'whatsapp', 'outbound', 'sent', 'fake', now()),
                ($1, $2, 'whatsapp', 'outbound', 'failed', 'meta', now()), ($1, $2, 'sms', 'outbound', 'sent', 'inforu', now()),
                ($3, $4, 'whatsapp', 'outbound', 'sent', 'meta', now())`,
        [orgA, lead, orgB, leadB],
      );
      const n = 800_000_000 + Math.floor(Math.random() * 100_000_000);
      await q(
        `insert into app.billing_invoices (organization_id, request_id, number, issued_on, business_name, description, net_agorot, vat_rate_bp, vat_agorot, total_agorot, status)
         values ($1, $2, $3, $4::date, 'עסק בריא', 'מנוי', 10000, 1800, 1800, 11800, 'issued'),
                ($1, $8, $9, $4::date, 'עסק בריא', 'חבילת SMS', 3500, 1800, 630, 4130, 'pending'),
                ($5, $6, $7, ($4::date - interval '2 months')::date, 'עסק שקט', 'מנוי', 5000, 1800, 900, 5900, 'issued')`,
        [orgA, randomUUID(), n, month, orgB, randomUUID(), n + 1, randomUUID(), n + 2],
      );
    });

    // this month's storage snapshot (the job's), taken once only
    const taken = await asAdmin(async (q) => (await q<{ n: number }>("select app.take_storage_snapshots(5000) as n")).rows[0].n);
    expect(taken).toBeGreaterThanOrEqual(2);
    expect(await asAdmin(async (q) => (await q<{ n: number }>("select app.take_storage_snapshots(5000) as n")).rows[0].n)).toBe(0);
    expect(await asAdmin((q) => count(q, "select 1 from app.storage_month_snapshots where organization_id = $1", [orgA]))).toBe(1);
    const before = await asAdmin((q) => count(q, "select 1 from app.platform_log where action = 'costs.read' and actor_id = $1 and organization_id = $2", [finance.id, orgA]));
    const a = (await costs(finance.id, month, orgA)).rows;
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({
      id: orgA,
      sms: { quantity: 4, cost_agorot: 22 },
      whatsapp: { quantity: 1, cost_agorot: 30 },
      // 021982: AI credits from app.ai_usage_months; none used = 0, and the unset price is not named while nothing was used
      ai: { quantity: 0, cost_agorot: null },
      storage: { quantity: 0, cost_agorot: 0 },
      cost_agorot: 52,
      missing_prices: [],
      paid_net_agorot: 10000,
      paid_total_agorot: 11800,
      invoices: 1,
      pending_net_agorot: 3500,
      pending_total_agorot: 4130,
      pending_invoices: 1,
      margin_agorot: 9948,
    });
    expect(await asAdmin((q) => count(q, "select 1 from app.platform_log where action = 'costs.read' and actor_id = $1 and organization_id = $2", [finance.id, orgA]))).toBe(before + 1);

    // the platform owner reads the list too; another business has its own usage only, an invoice of another month is not
    // this month's, and the answer holds counts and agorot only
    const all = await costs(owner.id, month, null);
    const b = all.rows.find((r) => r.id === orgB);
    expect(b).toMatchObject({ sms: { quantity: 7, cost_agorot: 39 }, whatsapp: { quantity: 1 }, paid_net_agorot: 0, invoices: 0, margin_agorot: -69 });
    expect(all.rows.find((r) => r.id === orgA)?.margin_agorot).toBe(9948);
    expect(JSON.stringify(all)).not.toContain("לקוח");

    // a price cleared = that cost is not counted, the row names the missing price and sorts after the full rows
    await asMfaUser(owner.id, (q) => q("select public.platform_set_unit_price('sms_segment', null)"));
    const cleared = await costs(owner.id, month, null);
    const rowA = cleared.rows.find((r) => r.id === orgA);
    expect(rowA).toMatchObject({ sms: { quantity: 4, cost_agorot: null }, cost_agorot: 30, missing_prices: ["sms_segment"], margin_agorot: 9970 });
    const firstMissing = cleared.rows.findIndex((r) => r.missing_prices.length > 0);
    expect(firstMissing).toBeGreaterThanOrEqual(0);
    expect(cleared.rows.slice(firstMissing).every((r) => r.missing_prices.length > 0)).toBe(true);
    await asMfaUser(owner.id, (q) => q("select public.platform_set_unit_price('sms_segment', 5.5)"));
  });

  it("rounds half up, and counts a give-back in its charge's month across a month boundary, never below 0", async () => {
    const month = await thisMonth();
    const carol = await createUser("adm07-carol");
    const orgC = await createOrg(carol.id, "עסק גבול");
    const prev = await asAdmin(async (q) => (await q<{ m: string }>("select (date_trunc('month', $1::date) - interval '1 month')::date::text as m", [month])).rows[0].m);
    await asAdmin(async (q) => {
      await q("select app.sms_balance_move($1, 'grant', 300, null, 300, null, null)", [orgC]);
      // last month: a charge of 4 segments, given back in full THIS month
      const oldJob = randomUUID();
      await q("select app.sms_balance_move($1, 'charge', -4, $2, null, null, null, 4)", [orgC, oldJob]);
      await q("set local session_replication_role = replica");
      await q("update app.sms_balance_movements set created_at = ($2::date + time '12:00') at time zone 'Asia/Jerusalem' where organization_id = $1 and job_id = $3", [orgC, prev, oldJob]);
      await q("set local session_replication_role = origin");
      await q("select app.sms_balance_move($1, 'refund', 4, $2, null, null, null)", [orgC, oldJob]);
      // this month: 3 segments
      await q("select app.sms_balance_move($1, 'charge', -3, $2, null, null, null, 3)", [orgC, randomUUID()]);
      await q("insert into app.storage_month_snapshots (organization_id, month, bytes) values ($1, date_trunc('month', $2::date)::date, $3)", [orgC, month, 2 * 1024 ** 3]);
    });
    type M = { months: { month: string; rows: CostRow[] }[] };
    const before = await asAdmin((q) => count(q, "select 1 from app.platform_log where action = 'costs.read' and organization_id = $1", [orgC]));
    const both = await asMfaUser(finance.id, async (q) => (await q<{ c: M }>("select public.platform_org_costs($1::date, $2, 100, 0, 2) as c", [month, orgC])).rows[0].c);
    expect(both.months.map((m) => m.month)).toEqual([`${month.slice(0, 7)}-01`, prev]);
    // this month: 3 x 5.5 = 16.5 -> 17; the later give-back of last month's charge is not taken off this month
    expect(both.months[0].rows[0].sms).toEqual({ quantity: 3, cost_agorot: 17 });
    // last month: the charge less its own give-back
    expect(both.months[1].rows[0].sms).toEqual({ quantity: 0, cost_agorot: 0 });
    // storage: each month by its own snapshot (2 GiB at 1 ₪ a GB = 200 agorot); a month without one has no data
    expect(both.months[0].rows[0].storage).toEqual({ quantity: 2 * 1024 ** 3, cost_agorot: 200 });
    expect(both.months[1].rows[0].storage).toEqual({ quantity: null, cost_agorot: null });
    // two months in one call write one log line
    expect(await asAdmin((q) => count(q, "select 1 from app.platform_log where action = 'costs.read' and organization_id = $1", [orgC]))).toBe(before + 1);
    expect((await pgError(asMfaUser(finance.id, (q) => q("select public.platform_org_costs($1::date, null, 100, 0, 2)", [month]))))).toMatchObject({ hint: "costs:months" });
    expect((await pgError(asMfaUser(finance.id, (q) => q("select public.platform_org_costs($1::date, $2, 100, 0, 4)", [month, orgC]))))).toMatchObject({ hint: "costs:months" });
  });

  it("021982: the AI line counts the month's credits (persons' and automations'), priced by ai_credit, named when unpriced", async () => {
    const month = await thisMonth();
    const dana = await createUser("adm07-dana");
    const orgD = await createOrg(dana.id, "עסק AI");
    await asAdmin(async (q) => {
      await q(
        `insert into app.ai_usage_months (organization_id, month, credits, automation_credits)
         values ($1, date_trunc('month', $2::date)::date, 7, 4),
                ($1, (date_trunc('month', $2::date) - interval '1 month')::date, 50, 50)`,
        [orgD, month],
      );
      // BIL-13 bought credits (app.ai_credit_movements): a charge of 5 counts; a charge of 3 given back in full does not; a
      // charge of 6 made last month and given back this month touches neither this month nor (below 0) last month
      await q("select app.ai_credit_move($1, 'grant', 100, null, null, 'test')", [orgD]);
      const kept = randomUUID();
      const back = randomUUID();
      const old = randomUUID();
      await q("select app.ai_credit_move($1, 'charge', -5, $2, null, null)", [orgD, kept]);
      await q("select app.ai_credit_move($1, 'charge', -3, $2, null, null)", [orgD, back]);
      await q("select app.ai_credit_move($1, 'refund', 3, $2, null, null)", [orgD, back]);
      await q("select app.ai_credit_move($1, 'charge', -6, $2, null, null)", [orgD, old]);
      await q("set local session_replication_role = replica");
      await q(
        "update app.ai_credit_movements set created_at = ((date_trunc('month', $2::date) - interval '1 month')::date + time '12:00') at time zone 'Asia/Jerusalem' where organization_id = $1 and usage_id = $3",
        [orgD, month, old],
      );
      await q("set local session_replication_role = origin");
      await q("select app.ai_credit_move($1, 'refund', 6, $2, null, null)", [orgD, old]);
    });
    const setAi = (price: number | null) => asMfaUser(owner.id, (q) => q("select public.platform_set_unit_price('ai_credit', $1)", [price]));
    const rowOf = async () => (await costs(finance.id, month, orgD)).rows[0];

    // 11 included + 5 bought = 16 credits x 2.5 agorot = 40, in the row's cost and margin; last month's credits are not
    // this month's
    await setAi(2.5);
    const priced = await rowOf();
    expect(priced.ai).toEqual({ quantity: 16, cost_agorot: 40 });
    expect(priced.missing_prices).not.toContain("ai_credit");
    expect(priced.cost_agorot).toBe(40);
    expect(priced.margin_agorot).toBe(-40);
    // last month: 100 included; the charge of 6 less its own later give-back is 0
    type M = { months: { month: string; rows: CostRow[] }[] };
    const two = await asMfaUser(finance.id, async (q) => (await q<{ c: M }>("select public.platform_org_costs($1::date, $2, 100, 0, 2) as c", [month, orgD])).rows[0].c);
    expect(two.months[1].rows[0].ai.quantity).toBe(100);

    // no price: the cost is not counted and the row names the missing price, like the SMS line
    await setAi(null);
    const unpriced = await rowOf();
    expect(unpriced.ai).toEqual({ quantity: 16, cost_agorot: null });
    expect(unpriced.missing_prices).toContain("ai_credit");
    expect(unpriced.cost_agorot).toBe(0);
  });

  it("pages the business list", async () => {
    const month = await thisMonth();
    type P = { total: number; offset: number; limit: number; next_offset: number | null; rows: CostRow[] };
    const page = (offset: number) =>
      asMfaUser(finance.id, async (q) => (await q<{ c: P }>("select public.platform_org_costs($1::date, null, 1, $2) as c", [month, offset])).rows[0].c);
    const first = await page(0);
    expect(first.rows).toHaveLength(1);
    expect(first.total).toBeGreaterThanOrEqual(3);
    expect(first.next_offset).toBe(1);
    const last = await page(first.total - 1);
    expect(last.rows).toHaveLength(1);
    expect(last.next_offset).toBeNull();
    expect(last.rows[0].id).not.toBe(first.rows[0].id);
  });

  it("never snapshots a deleted business, and the snapshot table is closed to clients", async () => {
    const dora = await createUser("adm07-dora");
    const orgD = await createOrg(dora.id, "עסק שנמחק");
    await asAdmin((q) => q("update public.organizations set deleted_at = now() where id = $1", [orgD]));
    await asAdmin((q) => q("select app.take_storage_snapshots(5000)"));
    expect(await asAdmin((q) => count(q, "select 1 from app.storage_month_snapshots where organization_id = $1", [orgD]))).toBe(0);
    for (const role of ["authenticated", "anon", "service_role"]) {
      expect(await asAdmin(async (q) => (await q<{ s: boolean; e: boolean }>("select has_table_privilege($1, 'app.storage_month_snapshots', 'select') as s, has_function_privilege($1, 'app.take_storage_snapshots(integer)', 'execute') as e", [role])).rows[0])).toEqual({ s: false, e: false });
    }
  });

  it("refuses roles without finance, sessions without aal2 and months out of range", async () => {
    const month = await thisMonth();
    for (const who of [support.id, readonly.id, alice.id]) expect((await pgError(costs(who, month, null))).code).toBe("42501");
    expect((await pgError(asUser(finance.id, (q) => q("select public.platform_org_costs(current_date, null, 10)"))))).toMatchObject({ code: "42501" });
    expect((await pgError(costs(finance.id, "2025-12-01", null))).hint).toBe("costs:month");
    expect((await pgError(asMfaUser(finance.id, (q) => q("select public.platform_org_costs((current_date + interval '2 months')::date, null, 10)"))))).toMatchObject({ hint: "costs:month" });
    const can = await asAdmin(async (q) =>
      (await q<{ a: boolean }>("select has_function_privilege('authenticated', 'app.platform_org_cost_row(uuid, timestamptz, timestamptz, date, date, numeric, numeric, numeric, numeric)', 'execute') as a")).rows[0].a,
    );
    expect(can).toBe(false);
  });
});

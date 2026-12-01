import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asAdmin, asMfaUser, asUser, closePool, count, createOrg, createUser, insertLead, pgError } from "./helpers";

// ADM-07 (021434): cost per business against what it paid, with unit prices the platform owner sets (logged), read only
// through platform_* functions at aal2 (finance and the platform owner).

type Line = { quantity: number | null; cost_agorot: number | null };
type CostRow = {
  id: string; name: string; sms: Line; whatsapp: Line; ai: Line; storage: Line; cost_agorot: number; missing_prices: string[];
  paid_net_agorot: number; paid_total_agorot: number; invoices: number; margin_agorot: number;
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

  it("counts SMS segments, WhatsApp messages and invoices of the month for each business, and logs the read", async () => {
    const month = await thisMonth();
    const lead = await insertLead(alice.id, orgA, { full_name: "לקוח הודעה" });
    const leadB = await insertLead(bob.id, orgB, { full_name: "לקוח ב" });
    await asAdmin(async (q) => {
      await q("select app.sms_balance_move($1, 'grant', 300, null, 300, null, null)", [orgA]);
      await q("select app.sms_balance_move($1, 'charge', -5, $2, null, null, null, 5)", [orgA, randomUUID()]);
      await q("select app.sms_balance_move($1, 'refund', 2, $2, null, null, null)", [orgA, randomUUID()]);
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
        `insert into app.billing_invoices (organization_id, request_id, number, issued_on, business_name, description, net_agorot, vat_rate_bp, vat_agorot, total_agorot)
         values ($1, $2, $3, $4::date, 'עסק בריא', 'מנוי', 10000, 1800, 1800, 11800),
                ($5, $6, $7, ($4::date - interval '2 months')::date, 'עסק שקט', 'מנוי', 5000, 1800, 900, 5900)`,
        [orgA, randomUUID(), n, month, orgB, randomUUID(), n + 1],
      );
    });

    const a = (await costs(finance.id, month, orgA)).rows;
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({
      id: orgA,
      sms: { quantity: 4, cost_agorot: 22 },
      whatsapp: { quantity: 1, cost_agorot: 30 },
      ai: { quantity: null, cost_agorot: null },
      storage: { quantity: 0, cost_agorot: 0 },
      cost_agorot: 52,
      missing_prices: [],
      paid_net_agorot: 10000,
      paid_total_agorot: 11800,
      invoices: 1,
      margin_agorot: 9948,
    });
    // another business: its own usage only, and an invoice of another month is not this month's
    const all = await costs(owner.id, month, null);
    const b = all.rows.find((r) => r.id === orgB);
    expect(b).toMatchObject({ sms: { quantity: 7, cost_agorot: 39 }, whatsapp: { quantity: 1 }, paid_net_agorot: 0, invoices: 0, margin_agorot: -69 });
    expect(all.rows.find((r) => r.id === orgA)?.margin_agorot).toBe(9948);
    // counts and agorot only: no customer name, no lead
    expect(JSON.stringify(all)).not.toContain("לקוח");
    expect(await asAdmin((q) => count(q, "select 1 from app.platform_log where action = 'costs.read' and actor_id = $1 and organization_id = $2", [finance.id, orgA]))).toBe(1);

    // a price cleared = that cost is not counted, and the business with usage names the missing price
    await asMfaUser(owner.id, (q) => q("select public.platform_set_unit_price('sms_segment', null)"));
    const cleared = (await costs(owner.id, month, orgA)).rows[0];
    expect(cleared).toMatchObject({ sms: { quantity: 4, cost_agorot: null }, cost_agorot: 30, missing_prices: ["sms_segment"], margin_agorot: 9970 });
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

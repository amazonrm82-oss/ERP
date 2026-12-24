import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asMfaUser, asUser, closePool, count, createOrg, createUser, insertLead, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = Record<string, unknown>;

const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
const GB = 1024 * 1024 * 1024;

// ---------------------------------------------------------------------------------------------------------------------
// BIL-13 storage add-ons (backlog 20א, 021629): a monthly add-on on the subscription's renewal, effective at once
// ---------------------------------------------------------------------------------------------------------------------
describe("BIL-13: storage add-ons (021629)", () => {
  const ciphertext = `ps1.1.${"a".repeat(16)}.${"b".repeat(40)}.${"c".repeat(22)}`;
  let staff: U, support: U, finance: U;
  let hadFake: string | null = null;
  let seenAt: string | null = null;
  let plan: { key: string; monthly: number; annual: number; unit: string };

  beforeAll(async () => {
    staff = await createUser("storage-platform-owner");
    support = await createUser("storage-platform-support");
    finance = await createUser("storage-platform-finance");
    await asAdmin(async (q) => {
      for (const [u, role] of [[staff, "owner"], [support, "support"], [finance, "finance"]] as const) {
        await q("insert into app.platform_staff (user_id, role) values ($1, $2) on conflict (user_id) do update set role = excluded.role", [u.id, role]);
      }
      hadFake = (await q<{ v: string }>("select value as v from app.settings where key = 'billing_fake'")).rows[0]?.v ?? null;
      await q("insert into app.settings (key, value) values ('billing_fake', 'on') on conflict (key) do update set value = excluded.value");
      seenAt = (await q<{ v: string }>("select last_claimed_at::text as v from app.job_kind_seen where kind = 'billing.charge'")).rows[0]?.v ?? null;
      await q("insert into app.job_kind_seen (kind, last_claimed_at) values ('billing.charge', now()) on conflict (kind) do update set last_claimed_at = now()");
    });
    plan = await asAdmin((q) =>
      one<{ key: string; monthly: number; annual: number; unit: string }>(
        q,
        "select key, price_monthly_agorot::int as monthly, price_annual_agorot::int as annual, price_unit as unit from public.plans where availability = 'available' and price_unit = 'seat' and price_monthly_agorot > 0 order by position limit 1",
      ),
    );
    expect(plan).toBeDefined();
  });
  afterAll(async () => {
    await asAdmin(async (q) => {
      await q("delete from app.platform_staff where user_id = any($1::uuid[])", [[staff.id, support.id, finance.id]]);
      await q("delete from app.storage_addon_prices");
      if (hadFake === null) await q("delete from app.settings where key = 'billing_fake'");
      else await q("update app.settings set value = $1 where key = 'billing_fake'", [hadFake]);
      await q("update app.job_kind_seen set last_claimed_at = $1::timestamptz where kind = 'billing.charge'", [seenAt]);
    });
  });

  // a business with a running paid period, a saved method, a 1 GB storage cap of its own (an override) and one seat
  async function paidOrg(label: string) {
    const owner = await createUser(`${label}-owner`);
    const org = await createOrg(owner.id, `עסק ${label}`);
    const admin = await addMember(org, owner.id, "admin", `${label}-admin`);
    const member = await addMember(org, owner.id, "member", `${label}-member`);
    await asAdmin(async (q) => {
      await q("update public.organizations set status = 'active' where id = $1", [org]);
      await q(
        `update public.subscriptions set plan_key = $2, status = 'active', provider = 'fake', billing_cycle = 'monthly', seats = 3,
                current_period_start = now() - interval '10 days', current_period_end = now() + interval '20 days',
                limit_overrides = coalesce(limit_overrides, '{}'::jsonb) || '{"storage_gb": 1}'::jsonb
          where organization_id = $1`,
        [org, plan.key],
      );
    });
    return { owner, admin, member, org };
  }
  const withMethod = (org: string) =>
    asAdmin((q) =>
      q(
        `insert into app.billing_accounts (organization_id, provider, token_ciphertext, token_ref, card_last4, card_exp_month, card_exp_year, token_set_at)
         values ($1, 'fake', $2, gen_random_uuid(), '4242', 12, 2030, now())
         on conflict (organization_id) do update set provider = excluded.provider, token_ciphertext = excluded.token_ciphertext,
           token_ref = excluded.token_ref, token_set_at = excluded.token_set_at`,
        [org, ciphertext],
      ),
    );
  const setPrice = (gb: number, price: number | null) => asMfaUser(staff.id, (q) => q("select public.platform_set_storage_addon_price($1, $2)", [gb, price]));
  const addons = (u: U, org: string) => asUser(u.id, async (q) => (await one<{ r: Answer }>(q, "select public.billing_storage_addons($1) as r", [org])).r);
  const choose = (u: U, org: string, gb: number | null, shown: number | null) =>
    asUser(u.id, async (q) => (await one<{ r: Answer }>(q, "select public.billing_storage_addon_set($1, $2, $3) as r", [org, gb, shown])).r);
  const limit = (org: string) => asAdmin(async (q) => Number((await one<{ v: string | null }>(q, "select app.org_limit($1, 'storage_gb')::text as v", [org])).v));
  const quotaOk = (org: string, bytes: number) =>
    asAdmin(async (q) => (await one<{ ok: boolean }>(q, "select app.files_quota_ok($1, $2) as ok", [org, bytes])).ok);
  const hint = async (p: Promise<unknown>) => {
    const e = await pgError(p);
    return e.hint ?? e.code;
  };

  it("only the platform owner sets prices (logged); staff read them; the table starts empty; caps hold", async () => {
    expect(await asAdmin((q) => count(q, "select 1 from app.storage_addon_prices"))).toBe(0);
    expect((await pgError(asMfaUser(support.id, (q) => q("select public.platform_set_storage_addon_price(10, 1900)")))).code).toBe("42501");
    expect((await pgError(asMfaUser(finance.id, (q) => q("select public.platform_set_storage_addon_price(10, 1900)")))).code).toBe("42501");
    expect((await pgError(asUser(staff.id, (q) => q("select public.platform_set_storage_addon_price(10, 1900)")))).code).toBe("42501");
    expect(await hint(setPrice(0, 1900))).toBe("storage_addon:size");
    expect(await hint(setPrice(10, 50))).toBe("storage_addon:price");
    for (const [i, n] of [10, 20, 30, 40, 50].entries()) await setPrice(n, 1000 + i);
    expect(await hint(setPrice(60, 2000))).toBe("storage_addon:max");
    await setPrice(50, null);
    await setPrice(60, 2000);
    const read = await asMfaUser(finance.id, async (q) => (await one<{ r: Answer }>(q, "select public.platform_storage_addon_prices() as r")).r);
    expect((read.sizes as Answer[]).map((p) => [p.gb, p.price_agorot])).toEqual([[10, 1000], [20, 1001], [30, 1002], [40, 1003], [50, null], [60, 2000]]);
    expect(await asAdmin((q) => count(q, "select 1 from app.platform_log where action = 'storage_addon.price'"))).toBeGreaterThanOrEqual(7);
    await asAdmin((q) => q("delete from app.storage_addon_prices"));
  });

  it("hidden until priced: nothing is on sale and nothing can be chosen", async () => {
    const { owner, admin, member, org } = await paidOrg("storage-a");
    await withMethod(org);
    expect(await addons(admin, org)).toMatchObject({ allowed: true, sizes: [], addon: null, plan_gb: 1, limit_gb: 1, refused: null });
    expect(await addons(member, org)).toEqual({ allowed: false });
    expect(await hint(choose(owner, org, 10, 1900))).toBe("billing:storage_addon");
  });

  it("only the active owner chooses, at the price shown, with a method; the limit grows at once and every reader agrees", async () => {
    await setPrice(10, 1900);
    await setPrice(50, 5900);
    await setPrice(200, 14900);
    const { owner, admin, member, org } = await paidOrg("storage-b");
    expect(await hint(choose(admin, org, 10, 1900))).toBe("billing:owner");
    expect(await hint(choose(member, org, 10, 1900))).toBe("billing:owner");
    expect(await hint(choose(owner, org, 10, 1900))).toBe("billing:no_method");
    await withMethod(org);
    expect(await hint(choose(owner, org, 10, 1800))).toBe("billing:price_changed");
    expect(await hint(choose(owner, org, 30, 1900))).toBe("billing:storage_addon");
    expect(await quotaOk(org, 5 * GB)).toBe(false);
    expect(await choose(owner, org, 10, 1900)).toMatchObject({ status: "set", gb: 10, over_limit: false });
    expect(await limit(org)).toBe(11);
    expect(await quotaOk(org, 5 * GB)).toBe(true);
    const usage = await asUser(owner.id, async (q) => (await one<{ r: Answer }>(q, "select public.org_plan_usage($1) as r", [org])).r);
    expect(Number((usage.usage as Answer[]).find((r) => r.key === "storage_gb")?.limit)).toBe(11);
    // the same choice again changes nothing; a change of size replaces it (one add-on at a time)
    expect((await choose(owner, org, 10, 1900)).status).toBe("unchanged");
    expect(await choose(owner, org, 50, 5900)).toMatchObject({ status: "set", gb: 50 });
    expect(await limit(org)).toBe(51);
    const read = await addons(admin, org);
    expect(read).toMatchObject({ owner: false, addon: { gb: 50, monthly_agorot: 5900 }, plan_gb: 1, limit_gb: 51, renewal_cycle: "monthly", renewal_addon_net: 5900 });
    expect((read.sizes as Answer[]).map((s) => s.gb)).toEqual([10, 50, 200]);
    // the summary and the quote show it
    const summary = await asUser(owner.id, async (q) => (await one<{ r: Answer }>(q, "select public.billing_summary($1) as r", [org])).r);
    expect(summary.storage_addon).toEqual({ gb: 50, monthly_agorot: 5900, renewal_net: 5900 });
    const quote = await asUser(owner.id, async (q) => (await one<{ r: Answer }>(q, "select public.billing_quote($1, $2, 'annual', 3) as r", [org, plan.key])).r);
    expect(quote.storage_addon_net).toBe(5900 * 12);
    // a later price change keeps the holder's price
    await setPrice(50, 6900);
    expect((await addons(owner, org)).addon).toMatchObject({ monthly_agorot: 5900 });
    await setPrice(50, 5900);
    expect(await asAdmin((q) => count(q, "select 1 from public.audit_log where organization_id = $1 and action = 'billing_storage_addon'", [org]))).toBe(2);
    // a plan without a storage cap ignores the add-on and refuses a new one
    await asAdmin((q) => q("update public.subscriptions set limit_overrides = limit_overrides || '{\"storage_gb\": null}'::jsonb where organization_id = $1", [org]));
    expect(await asAdmin(async (q) => (await one<{ v: string | null }>(q, "select app.org_limit($1, 'storage_gb')::text as v", [org])).v)).toBeNull();
    expect(await hint(choose(owner, org, 200, 14900))).toBe("billing:storage_unlimited");
    // other keys are answered as before
    expect(await asAdmin(async (q) => (await one<{ v: string | null }>(q, "select app.org_limit($1, 'max_users')::text as v", [org])).v)).toBe(
      await asAdmin(async (q) => (await one<{ v: string | null }>(q, "select (p.limits ->> 'max_users') as v from public.plans p where p.key = $1", [plan.key])).v),
    );
  });

  it("refused without a running paid period, while a cancel is scheduled, while closed or while a charge is open", async () => {
    await setPrice(10, 1900);
    const { owner, org } = await paidOrg("storage-c");
    await withMethod(org);
    await asAdmin((q) => q("update public.subscriptions set cancel_at_period_end = true where organization_id = $1", [org]));
    expect(await hint(choose(owner, org, 10, 1900))).toBe("billing:cancel_scheduled");
    await asAdmin((q) => q("update public.subscriptions set cancel_at_period_end = false, provider = null where organization_id = $1", [org]));
    expect(await hint(choose(owner, org, 10, 1900))).toBe("billing:storage_unpaid");
    await asAdmin((q) => q("update public.subscriptions set provider = 'fake' where organization_id = $1", [org]));
    expect((await choose(owner, org, 10, 1900)).status).toBe("set");
    // an open charge: neither a change nor a removal
    await asAdmin((q) =>
      q(
        `insert into app.billing_requests (organization_id, kind, purpose, status, plan_key, billing_cycle, seats, period_start, period_end, net_agorot, vat_rate_bp, vat_agorot, total_agorot, provider)
         values ($1, 'charge', 'seats', 'pending', $2, 'monthly', 4, current_date, current_date + 20, 100, 1800, 18, 118, 'fake')`,
        [org, plan.key],
      ),
    );
    expect(await hint(choose(owner, org, null, null))).toBe("billing:busy");
    await asAdmin((q) => q("update app.billing_requests set status = 'failed', error_code = 'test_done', finished_at = now() where organization_id = $1 and status = 'pending'", [org]));
    // a business closed by staff: a new choice is refused; the owner may still remove
    await asAdmin((q) => q("update public.organizations set status = 'suspended' where id = $1", [org]));
    expect(await hint(choose(owner, org, 10, 1900))).toBe("billing:closed");
    expect((await choose(owner, org, null, null)).status).toBe("removed");
    expect(await limit(org)).toBe(1);
  });

  it("removal never deletes a file: over the new limit new uploads are refused until space is freed", async () => {
    await setPrice(10, 1900);
    const { owner, org } = await paidOrg("storage-d");
    await withMethod(org);
    // a tiny cap of its own (about 10 MB), so one file (at most 25 MB) passes it
    await asAdmin((q) => q("update public.subscriptions set limit_overrides = limit_overrides || '{\"storage_gb\": 0.01}'::jsonb where organization_id = $1", [org]));
    await choose(owner, org, 10, 1900);
    const lead = await insertLead(owner.id, org);
    const file = await asAdmin(async (q) =>
      (await one<{ id: string }>(
        q,
        "insert into public.files (organization_id, lead_id, name, mime_type, size_bytes) values ($1, $2, 'גדול.pdf', 'application/pdf', $3) returning id",
        [org, lead, 20 * 1024 * 1024],
      )).id,
    );
    const removed = await choose(owner, org, null, null);
    expect(removed).toMatchObject({ status: "removed", over_limit: true });
    expect(await asAdmin((q) => count(q, "select 1 from public.files where id = $1", [file]))).toBe(1);
    const e = await pgError(
      asAdmin((q) => q("insert into public.files (organization_id, lead_id, name, mime_type, size_bytes) values ($1, $2, 'עוד.pdf', 'application/pdf', 1000)", [org, lead])),
    );
    expect(e.hint).toBe("limit:storage_gb");
    expect((await choose(owner, org, null, null)).status).toBe("unchanged");
  });

  it("the renewal charges the held add-on (monthly x1, annual x12) and names it on the invoice line", async () => {
    await setPrice(10, 1900);
    const { owner, org } = await paidOrg("storage-e");
    await withMethod(org);
    await choose(owner, org, 10, 1900);
    await asAdmin((q) =>
      q(
        "update public.subscriptions set current_period_end = app.billing_day_start(organization_id, app.billing_today(organization_id)), current_period_start = app.billing_day_start(organization_id, app.billing_today(organization_id) - 30) where organization_id = $1",
        [org],
      ),
    );
    await asAdmin((q) => q("select app.queue_billing_renewals()"));
    const req = await asAdmin((q) =>
      one<{ net: number; gb: number; addon: number; seats: number; description: string; vat: number; total: number; rate: number }>(
        q,
        `select r.net_agorot::int as net, r.storage_addon_gb as gb, r.storage_addon_agorot::int as addon, r.seats, app.billing_description(r) as description,
                r.vat_agorot::int as vat, r.total_agorot::int as total, r.vat_rate_bp as rate
           from app.billing_requests r where r.organization_id = $1 and r.purpose = 'renewal'`,
        [org],
      ),
    );
    expect(req.gb).toBe(10);
    expect(req.addon).toBe(1900);
    expect(req.net).toBe(plan.monthly * req.seats + 1900);
    expect(req.total).toBe(req.net + req.vat);
    expect(req.description).toContain("אחסון נוסף 10 GB");
    // the add-on cannot be changed while that renewal is open
    expect(await hint(choose(owner, org, null, null))).toBe("billing:busy");
    // annual: twelve months of the add-on
    expect(await asAdmin(async (q) => (await one<{ n: string }>(q, "select app.storage_addon_cycle_net(1900, 'annual')::text as n")).n)).toBe(String(1900 * 12));
    expect(await asAdmin(async (q) => (await one<{ n: string }>(q, "select app.storage_addon_cycle_net(null, 'monthly')::text as n")).n)).toBe("0");
  });

  it("a held add-on is not billed while the plan has no storage cap", async () => {
    await setPrice(10, 1900);
    const { owner, org } = await paidOrg("storage-h");
    await withMethod(org);
    await choose(owner, org, 10, 1900);
    await asAdmin(async (q) => {
      await q("update public.subscriptions set limit_overrides = limit_overrides || '{\"storage_gb\": null}'::jsonb where organization_id = $1", [org]);
      await q(
        "update public.subscriptions set current_period_end = app.billing_day_start(organization_id, app.billing_today(organization_id)), current_period_start = app.billing_day_start(organization_id, app.billing_today(organization_id) - 30) where organization_id = $1",
        [org],
      );
    });
    // the plan screen, the summary and the quote say the same: nothing is added
    expect(await addons(owner, org)).toMatchObject({ addon: { gb: 10 }, plan_gb: null, limit_gb: null, renewal_addon_net: 0 });
    const summary = await asUser(owner.id, async (q) => (await one<{ r: Answer }>(q, "select public.billing_summary($1) as r", [org])).r);
    expect(summary.storage_addon).toMatchObject({ gb: 10, renewal_net: 0 });
    const quote = await asUser(owner.id, async (q) => (await one<{ r: Answer }>(q, "select public.billing_quote($1, $2, 'monthly', 3) as r", [org, plan.key])).r);
    expect(quote.storage_addon_net).toBe(0);
    await asAdmin((q) => q("select app.queue_billing_renewals()"));
    const req = await asAdmin((q) =>
      one<{ gb: number | null; addon: number | null; net: number; seats: number; description: string }>(
        q,
        "select storage_addon_gb as gb, storage_addon_agorot as addon, net_agorot::int as net, seats, app.billing_description(r) as description from app.billing_requests r where organization_id = $1 and purpose = 'renewal'",
        [org],
      ),
    );
    expect(req).toMatchObject({ gb: null, addon: null, net: plan.monthly * req.seats });
    expect(req.description).not.toContain("אחסון נוסף");
  });

  it("a renewal without an add-on carries none", async () => {
    const { org } = await paidOrg("storage-f");
    await withMethod(org);
    await asAdmin((q) =>
      q(
        "update public.subscriptions set current_period_end = app.billing_day_start(organization_id, app.billing_today(organization_id)), current_period_start = app.billing_day_start(organization_id, app.billing_today(organization_id) - 30) where organization_id = $1",
        [org],
      ),
    );
    await asAdmin((q) => q("select app.queue_billing_renewals()"));
    const req = await asAdmin((q) =>
      one<{ gb: number | null; addon: number | null; net: number; seats: number }>(
        q,
        "select storage_addon_gb as gb, storage_addon_agorot as addon, net_agorot::int as net, seats from app.billing_requests where organization_id = $1 and purpose = 'renewal'",
        [org],
      ),
    );
    expect(req).toMatchObject({ gb: null, addon: null, net: plan.monthly * req.seats });
  });

  it("the check holds on the requests table and the tables are closed to clients", async () => {
    const { org } = await paidOrg("storage-g");
    const e = await pgError(
      asAdmin((q) =>
        q(
          `insert into app.billing_requests (organization_id, kind, purpose, status, plan_key, billing_cycle, seats, period_start, period_end, net_agorot, vat_rate_bp, vat_agorot, total_agorot, storage_addon_gb, storage_addon_agorot)
           values ($1, 'charge', 'seats', 'failed', $2, 'monthly', 1, current_date, current_date + 30, 100, 1800, 18, 118, 10, 50)`,
          [org, plan.key],
        ),
      ),
    );
    expect(e.code).toBe("23514");
    for (const t of ["storage_addons", "storage_addon_prices"]) {
      expect((await pgError(asUser(staff.id, (q) => q(`select 1 from app.${t}`)))).code).toBe("42501");
    }
  });
});

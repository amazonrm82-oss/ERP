import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asMfaUser, asService, asUser, closePool, count, createOrg, createUser, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = Record<string, unknown>;
type Job = { id: string; lease: string };

const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];

// WA-06 (owner, 14 December 2026, answers (750) ב and (751) א; migrations 021492 and 021493): the WhatsApp message wallet. A
// prepaid wallet in agorot at prices per Meta category set by the platform owner; bought like an SMS pack (SMS-04) against the
// fake clearing provider; charged and given back by functions WhatsApp part two's sender will call.

async function paidOrg(label: string) {
  const owner = await createUser(`${label}-owner`);
  const org = await createOrg(owner.id, `עסק ${label}`);
  const admin = await addMember(org, owner.id, "admin", `${label}-admin`);
  await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
  return { owner, admin, org };
}

const balance = (org: string) =>
  asAdmin(async (q) => {
    const r = (await q<{ b: string }>("select balance_agorot::text as b from app.whatsapp_balances where organization_id = $1", [org])).rows[0];
    return r ? Number(r.b) : null;
  });
// a load the way the platform owner makes one (the single writer, as the server)
const load = (org: string, amount: number) => asAdmin((q) => q("select app.whatsapp_balance_move($1, 'grant', $2, null, null, null, null)", [org, amount]));
const charge = (org: string, category: string, ref: string) =>
  asAdmin(async (q) => (await one<{ r: string | null }>(q, "select app.whatsapp_balance_charge($1, $2, $3) as r", [org, category, ref])).r);
const refund = (org: string, ref: string) =>
  asAdmin(async (q) => (await one<{ r: boolean }>(q, "select app.whatsapp_balance_refund($1, $2) as r", [org, ref])).r);
const setPrice = (category: string, cost: number | null, price: number | null) =>
  asAdmin(async (q) => {
    await q(
      `insert into app.whatsapp_prices (category, meta_cost_agorot, price_agorot) values ($1, $2, $3)
       on conflict (category) do update set meta_cost_agorot = excluded.meta_cost_agorot, price_agorot = excluded.price_agorot`,
      [category, cost, price],
    );
  });

describe("WA-06: the WhatsApp wallet (021492)", () => {
  let staff: U;
  let support: U;
  let finance: U;
  let savedPrices: Answer[] = [];
  let savedPacks: string[] = [];
  let hadFake: string | null = null;

  beforeAll(async () => {
    staff = await createUser("wa06-platform-owner");
    support = await createUser("wa06-platform-support");
    finance = await createUser("wa06-platform-finance");
    await asAdmin(async (q) => {
      for (const [u, role] of [[staff, "owner"], [support, "support"], [finance, "finance"]] as const) {
        await q("insert into app.platform_staff (user_id, role) values ($1, $2) on conflict (user_id) do update set role = excluded.role", [u.id, role]);
      }
      savedPrices = (await q<Answer>("select category, meta_cost_agorot, price_agorot from app.whatsapp_prices")).rows;
      savedPacks = (await q<{ p: string[] }>("select packs::text[] as p from app.whatsapp_wallet_settings where id")).rows[0]?.p ?? [];
      hadFake = (await q<{ v: string }>("select value as v from app.settings where key = 'billing_fake'")).rows[0]?.v ?? null;
      await q("insert into app.settings (key, value) values ('billing_fake', 'on') on conflict (key) do update set value = excluded.value");
    });
  });
  afterAll(async () => {
    await asAdmin(async (q) => {
      await q("delete from app.platform_staff where user_id = any($1::uuid[])", [[staff.id, support.id, finance.id]]);
      await q("delete from app.whatsapp_prices");
      for (const p of savedPrices) {
        await q("insert into app.whatsapp_prices (category, meta_cost_agorot, price_agorot) values ($1, $2, $3)", [p.category, p.meta_cost_agorot, p.price_agorot]);
      }
      await q("update app.whatsapp_wallet_settings set packs = $1::bigint[] where id", [savedPacks]);
      if (hadFake === null) await q("delete from app.settings where key = 'billing_fake'");
      else await q("update app.settings set value = $1 where key = 'billing_fake'", [hadFake]);
    });
  });

  it("the tables are in schema app with RLS on and no client grants; nothing is priced or on sale by the migration", async () => {
    const rows = await asAdmin((q) =>
      q<{ t: string; rls: boolean; grants: number }>(
        `select c.relname as t, c.relrowsecurity as rls,
                (select count(*)::int from information_schema.role_table_grants g
                  where g.table_schema = 'app' and g.table_name = c.relname and g.grantee in ('anon', 'authenticated', 'service_role')) as grants
           from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'app' and c.relname = any($1::text[]) order by c.relname`,
        [["whatsapp_prices", "whatsapp_wallet_settings", "whatsapp_balances", "whatsapp_balance_movements", "whatsapp_usage_months", "billing_whatsapp_grants"]],
      ),
    );
    expect(rows.rows).toHaveLength(6);
    for (const r of rows.rows) expect([r.t, r.rls, r.grants]).toEqual([r.t, true, 0]);
    // read before this file changed anything: the migration seeds no price and no pack (the platform owner sets them)
    expect(savedPrices.filter((p) => p.price_agorot !== null)).toEqual([]);
    expect(savedPacks).toEqual([]);
    for (const fn of ["whatsapp_balance_charge", "whatsapp_balance_refund", "whatsapp_balance_move"]) {
      const granted = await asAdmin((q) =>
        count(q, "select 1 from information_schema.routine_privileges where routine_schema = 'app' and routine_name = $1 and grantee in ('anon', 'authenticated', 'service_role')", [fn]),
      );
      expect(granted).toBe(0);
    }
  });

  it("prices: only the platform owner at aal2 sets them (logged); staff read cost and price; members read the customer price only", async () => {
    const { owner, org } = await paidOrg("wa06-prices");
    const outsider = await createUser("wa06-prices-outsider");
    expect((await pgError(asUser(staff.id, (q) => q("select public.platform_set_whatsapp_price('marketing', 10, 15)")))).code).toBe("42501");
    expect((await pgError(asMfaUser(support.id, (q) => q("select public.platform_set_whatsapp_price('marketing', 10, 15)")))).code).toBe("42501");
    expect((await pgError(asMfaUser(finance.id, (q) => q("select public.platform_set_whatsapp_price('marketing', 10, 15)")))).code).toBe("42501");
    expect((await pgError(asUser(owner.id, (q) => q("select public.platform_set_whatsapp_price('marketing', 10, 15)")))).code).toBe("42501");
    expect((await pgError(asMfaUser(staff.id, (q) => q("select public.platform_set_whatsapp_price('promo', 10, 15)")))).hint).toBe("whatsapp_price:category");
    expect((await pgError(asMfaUser(staff.id, (q) => q("select public.platform_set_whatsapp_price('marketing', -1, 15)")))).hint).toBe("whatsapp_price:value");
    expect((await pgError(asMfaUser(staff.id, (q) => q("select public.platform_set_whatsapp_price('marketing', 1, 1.00001)")))).hint).toBe("whatsapp_price:value");
    await asMfaUser(staff.id, (q) => q("select public.platform_set_whatsapp_price('marketing', 13.5, 20)"));
    await asMfaUser(staff.id, (q) => q("select public.platform_set_whatsapp_price('utility', 2.2, null)"));
    expect(await asAdmin((q) => count(q, "select 1 from app.platform_log where action = 'whatsapp.price' and actor_id = $1", [staff.id]))).toBe(2);

    const staffView = await asMfaUser(finance.id, async (q) => (await one<{ r: Answer }>(q, "select public.platform_whatsapp_prices() as r")).r);
    const prices = staffView.prices as Answer[];
    expect(prices.map((p) => p.category)).toEqual(["marketing", "utility", "authentication", "service"]);
    expect(prices[0]).toMatchObject({ meta_cost_agorot: 13.5, price_agorot: 20 });
    expect(prices[1]).toMatchObject({ meta_cost_agorot: 2.2, price_agorot: null });
    expect((await pgError(asUser(owner.id, (q) => q("select public.platform_whatsapp_prices()")))).code).toBe("42501");

    const member = await asUser(owner.id, async (q) => (await one<{ r: Answer }>(q, "select public.whatsapp_prices_for($1) as r", [org])).r);
    expect(member.allowed).toBe(true);
    expect(JSON.stringify(member)).not.toContain("meta_cost");
    expect((member.prices as Answer[])[0]).toEqual({ category: "marketing", price_agorot: 20 });
    expect(await asUser(outsider.id, async (q) => (await one<{ r: Answer }>(q, "select public.whatsapp_prices_for($1) as r", [org])).r)).toEqual({ allowed: false });
  });

  it("packs: the platform owner sets up to 5 amounts (sorted, logged); others cannot", async () => {
    expect((await pgError(asMfaUser(finance.id, (q) => q("select public.platform_set_whatsapp_packs(array[5000]::bigint[])")))).code).toBe("42501");
    expect((await pgError(asMfaUser(staff.id, (q) => q("select public.platform_set_whatsapp_packs(array[1,2,3,4,5,6]::bigint[])")))).hint).toBe("whatsapp_packs:value");
    expect((await pgError(asMfaUser(staff.id, (q) => q("select public.platform_set_whatsapp_packs(array[50]::bigint[])")))).hint).toBe("whatsapp_packs:value");
    const r = await asMfaUser(staff.id, async (q) => (await one<{ r: Answer }>(q, "select public.platform_set_whatsapp_packs(array[20000, 5000, 5000]::bigint[]) as r")).r);
    expect(r.packs).toEqual([5000, 20000]);
    expect(await asAdmin((q) => count(q, "select 1 from app.platform_log where action = 'whatsapp.packs' and actor_id = $1", [staff.id]))).toBeGreaterThan(0);
  });

  it("charge: no price = refused (never charged); never loaded = no_balance; floor 0 for marketing, -500 for utility and service", async () => {
    const { org } = await paidOrg("wa06-charge");
    await setPrice("marketing", 13, 20);
    await setPrice("utility", 2, 300);
    await setPrice("authentication", null, null);
    expect(await charge(org, "authentication", randomUUID())).toBe("no_price");
    expect(await charge(org, "promo", randomUUID())).toBe("category");
    expect(await charge(org, "marketing", randomUUID())).toBe("no_balance");
    await load(org, 1000);
    expect(await balance(org)).toBe(1000);
    // marketing stops at 0
    for (let i = 0; i < 50; i++) expect(await charge(org, "marketing", randomUUID())).toBeNull();
    expect(await balance(org)).toBe(0);
    expect(await charge(org, "marketing", randomUUID())).toBe("no_room");
    // utility may go down to -500
    expect(await charge(org, "utility", randomUUID())).toBeNull();
    expect(await balance(org)).toBe(-300);
    expect(await charge(org, "utility", randomUUID())).toBe("no_room");
    // the monthly counter per category
    const usage = await asAdmin((q) =>
      q<{ category: string; messages: number; a: string }>("select category, messages, amount_agorot::text as a from app.whatsapp_usage_months where organization_id = $1 order by category", [org]),
    );
    expect(usage.rows.map((u) => [u.category, u.messages, Number(u.a)])).toEqual([["marketing", 50, 1000], ["utility", 1, 300]]);
    // a direct change of the number without its movement is refused; movements are frozen
    expect((await pgError(asAdmin((q) => q("update app.whatsapp_balances set balance_agorot = 99999 where organization_id = $1", [org])))).hint).toBe("whatsapp_balance:movement");
    expect((await pgError(asAdmin((q) => q("update app.whatsapp_balance_movements set note = 'x' where organization_id = $1", [org])))).hint).toBe("whatsapp_balance:movement");
  });

  it("charge and give-back are idempotent per ref; a give-back never goes into a balance cleared after the charge (seq)", async () => {
    const { org } = await paidOrg("wa06-idem");
    await setPrice("marketing", 13, 20);
    await load(org, 1000);
    const ref = randomUUID();
    expect(await charge(org, "marketing", ref)).toBeNull();
    expect(await charge(org, "marketing", ref)).toBeNull();
    expect(await balance(org)).toBe(980);
    expect(await refund(org, ref)).toBe(true);
    expect(await refund(org, ref)).toBe(false);
    expect(await balance(org)).toBe(1000);
    expect(await refund(org, randomUUID())).toBe(false);
    // after a give-back the same ref may be charged again (a later try that went out)
    expect(await charge(org, "marketing", ref)).toBeNull();
    expect(await balance(org)).toBe(980);
    const usage = await asAdmin(async (q) =>
      one<{ m: number; a: string }>(q, "select messages as m, amount_agorot::text as a from app.whatsapp_usage_months where organization_id = $1 and category = 'marketing'", [org]),
    );
    expect([usage.m, Number(usage.a)]).toEqual([1, 20]);
    // cleared after the charge: nothing is given back
    await asAdmin((q) => q("select app.whatsapp_balance_clear($1, 'בדיקה')", [org]));
    expect(await balance(org)).toBe(0);
    expect(await refund(org, ref)).toBe(false);
    expect(await balance(org)).toBe(0);
    expect(await charge(org, "marketing", randomUUID())).toBe("no_balance");
    // review 3: the ref charged before the clear is refused too, never answered as "already charged"
    expect(await charge(org, "marketing", ref)).toBe("no_balance");
    // reloaded: the ref is charged afresh, and given back exactly once
    await load(org, 1000);
    expect(await charge(org, "marketing", ref)).toBeNull();
    expect(await balance(org)).toBe(980);
    expect(await refund(org, ref)).toBe(true);
    expect(await refund(org, ref)).toBe(false);
    expect(await balance(org)).toBe(1000);
  });

  it("review 2: the same ref in two businesses is charged and given back in each, apart", async () => {
    const a = await paidOrg("wa06-ref-a");
    const b = await paidOrg("wa06-ref-b");
    await setPrice("marketing", 13, 20);
    await setPrice("utility", 2, 300);
    await load(a.org, 1000);
    await load(b.org, 1000);
    const ref = randomUUID();
    expect(await charge(a.org, "marketing", ref)).toBeNull();
    expect(await charge(b.org, "utility", ref)).toBeNull();
    expect([await balance(a.org), await balance(b.org)]).toEqual([980, 700]);
    expect(await refund(b.org, ref)).toBe(true);
    expect([await balance(a.org), await balance(b.org)]).toEqual([980, 1000]);
    expect(await refund(b.org, ref)).toBe(false);
    expect(await refund(a.org, ref)).toBe(true);
    expect([await balance(a.org), await balance(b.org)]).toEqual([1000, 1000]);
    // a business never gives back another's charge
    const c = await paidOrg("wa06-ref-c");
    await load(c.org, 1000);
    expect(await refund(c.org, ref)).toBe(false);
    expect(await balance(c.org)).toBe(1000);
  });

  it("notices: once at 20% of the last load, once at 0, re-armed by the next load; to active owners only", async () => {
    const { owner, admin, org } = await paidOrg("wa06-notice");
    await setPrice("marketing", 13, 100);
    await load(org, 1000);
    const notices = () =>
      asAdmin((q) => q<{ t: string; u: string }>("select title as t, user_id::text as u from public.notifications where organization_id = $1 and title like 'ארנק%' or (organization_id = $1 and title like 'יתרת ארנק%') order by created_at", [org]));
    for (let i = 0; i < 7; i++) await charge(org, "marketing", randomUUID());
    expect((await notices()).rows).toHaveLength(0);
    await charge(org, "marketing", randomUUID()); // 200 = 20%
    await charge(org, "marketing", randomUUID()); // 100
    let rows = (await notices()).rows;
    expect(rows.map((r) => r.t)).toEqual(["יתרת ארנק ה-WhatsApp נמוכה"]);
    expect(rows.every((r) => r.u === owner.id)).toBe(true);
    expect(rows.some((r) => r.u === admin.id)).toBe(false);
    await charge(org, "marketing", randomUUID()); // 0
    rows = (await notices()).rows;
    expect(rows.map((r) => r.t)).toEqual(["יתרת ארנק ה-WhatsApp נמוכה", "ארנק ה-WhatsApp ריק"]);
    await load(org, 1000);
    for (let i = 0; i < 9; i++) await charge(org, "marketing", randomUUID());
    expect((await notices()).rows).toHaveLength(3);
  });

  it("review 3: a lock or serialization failure in the notice reaches the caller (the charge too); any other error only warns", async () => {
    const { org } = await paidOrg("wa06-notice-raise");
    await setPrice("marketing", 13, 100);
    await load(org, 1000);
    for (let i = 0; i < 7; i++) await charge(org, "marketing", randomUUID()); // 300 left; the next charge sends the low notice
    const ROLLBACK = "rollback: test-only trigger";
    const outcome = await asAdmin(async (q) => {
      // a test-only trigger on notifications that raises the SQLSTATE named in a transaction setting; all of it rolls back below
      await q(`create function public.t474_notice_raise() returns trigger language plpgsql as $f$
               begin
                 if current_setting('t474.raise', true) is not null and current_setting('t474.raise', true) <> '' then
                   raise exception 'test' using errcode = current_setting('t474.raise', true);
                 end if;
                 return new;
               end $f$`);
      await q("create trigger t474_notice_raise before insert on public.notifications for each row execute function public.t474_notice_raise()");
      const codes: Record<string, string | number | null> = {};
      for (const code of ["40P01", "40001", "55P03"]) {
        await q("savepoint s");
        await q("select set_config('t474.raise', $1, true)", [code]);
        try {
          await q("select app.whatsapp_balance_notice($1, 'low', 100)", [org]);
          codes[code] = null;
        } catch (error) {
          codes[code] = (error as { code?: string }).code ?? "none";
        }
        await q("rollback to savepoint s");
      }
      await q("select set_config('t474.raise', 'P0001', true)");
      codes.other = (await one<{ n: number }>(q, "select app.whatsapp_balance_notice($1, 'low', 100) as n", [org])).n;
      // through the charge: a 55P03 in its notice undoes the whole charge
      await q("savepoint s");
      await q("select set_config('t474.raise', '55P03', true)");
      try {
        await q("select app.whatsapp_balance_charge($1, 'marketing', $2)", [org, randomUUID()]);
        codes.charge = null;
      } catch (error) {
        codes.charge = (error as { code?: string }).code ?? "none";
      }
      await q("rollback to savepoint s");
      throw Object.assign(new Error(ROLLBACK), { codes });
    }).catch((error: Error & { codes?: Record<string, unknown> }) => {
      if (error.message !== ROLLBACK) throw error;
      return error.codes;
    });
    expect(outcome).toEqual({ "40P01": "40P01", "40001": "40001", "55P03": "55P03", other: 0, charge: "55P03" });
    expect(await balance(org)).toBe(300);
    expect(await asAdmin((q) => count(q, "select 1 from pg_proc where proname = 't474_notice_raise'"))).toBe(0);
  });

  it("RVW-212 (a): the balance's floor equals minus app.whatsapp_service_overdraft() (the two change together)", async () => {
    const row = await asAdmin(
      async (q) =>
        (
          await q<{ def: string; overdraft: number; note: string | null }>(
            `select pg_get_constraintdef(c.oid) as def, app.whatsapp_service_overdraft() as overdraft,
                    obj_description(c.oid, 'pg_constraint') as note
               from pg_constraint c
              where c.conrelid = 'app.whatsapp_balances'::regclass and c.contype = 'c'
                and pg_get_constraintdef(c.oid) like '%balance_agorot >=%'`,
          )
        ).rows,
    );
    expect(row).toHaveLength(1);
    // e.g. CHECK ((balance_agorot >= ('-500'::integer)::numeric))
    const floor = /balance_agorot >= \(*'?(-?[0-9]+)/.exec(row[0].def);
    expect(floor, row[0].def).not.toBeNull();
    expect(Number(floor?.[1])).toBe(-Number(row[0].overdraft));
    expect(row[0].note).toMatch(/whatsapp_service_overdraft/);
  });

  it("isolation: a business's reads show its own wallet only; members other than owners/admins learn nothing", async () => {
    const a = await paidOrg("wa06-iso-a");
    const b = await paidOrg("wa06-iso-b");
    const member = await addMember(a.org, a.owner.id, "member", "wa06-iso-member");
    await load(a.org, 5000);
    const own = await asUser(a.admin.id, async (q) => (await one<{ r: Answer }>(q, "select public.whatsapp_balance_summary($1) as r", [a.org])).r);
    expect(own).toMatchObject({ allowed: true, balance_agorot: 5000, loaded: true, in_plan: true });
    expect((own.usage as Answer[]).map((u) => u.category)).toEqual(["marketing", "utility", "authentication", "service"]);
    expect(JSON.stringify(own)).not.toMatch(/ref_id|actor|meta_cost/);
    expect(await asUser(member.id, async (q) => (await one<{ r: Answer }>(q, "select public.whatsapp_balance_summary($1) as r", [a.org])).r)).toEqual({ allowed: false });
    expect(await asUser(b.owner.id, async (q) => (await one<{ r: Answer }>(q, "select public.whatsapp_balance_summary($1) as r", [a.org])).r)).toEqual({ allowed: false });
    const bView = await asUser(b.owner.id, async (q) => (await one<{ r: Answer }>(q, "select public.whatsapp_balance_summary($1) as r", [b.org])).r);
    expect(bView).toMatchObject({ balance_agorot: 0, loaded: false, movements: [] });
    // no direct table access for a client
    expect((await pgError(asUser(a.owner.id, (q) => q("select * from app.whatsapp_balances")))).code).toBe("42501");
  });

  it("platform_whatsapp_grant: the platform owner only, at aal2, a whole amount, logged; staff read the balance", async () => {
    const { owner, org } = await paidOrg("wa06-grant");
    expect((await pgError(asUser(owner.id, (q) => q("select public.platform_whatsapp_grant($1, 5000, null)", [org])))).code).toBe("42501");
    expect((await pgError(asMfaUser(support.id, (q) => q("select public.platform_whatsapp_grant($1, 5000, null)", [org])))).code).toBe("42501");
    expect((await pgError(asUser(staff.id, (q) => q("select public.platform_whatsapp_grant($1, 5000, null)", [org])))).code).toBe("42501");
    expect((await pgError(asMfaUser(staff.id, (q) => q("select public.platform_whatsapp_grant($1, 50, null)", [org])))).hint).toBe("whatsapp_grant:amount");
    const r = await asMfaUser(staff.id, async (q) => (await one<{ r: Answer }>(q, "select public.platform_whatsapp_grant($1, 5000, 'קבלה 3') as r", [org])).r);
    expect(r).toEqual({ ok: true, balance_agorot: 5000 });
    expect(await asAdmin((q) => count(q, "select 1 from app.platform_log where action = 'whatsapp.grant' and organization_id = $1", [org]))).toBe(1);
    const view = await asMfaUser(support.id, async (q) => (await one<{ r: Answer }>(q, "select public.platform_whatsapp_balance($1) as r", [org])).r);
    expect(view).toMatchObject({ balance_agorot: 5000, loaded: true });
    expect((await pgError(asUser(owner.id, (q) => q("select public.platform_whatsapp_balance($1)", [org])))).code).toBe("42501");
  });

  it("clear: on cancellation and deletion, kept through suspension, read-only and BIL-10's own closing step", async () => {
    const a = await paidOrg("wa06-clear-a");
    await load(a.org, 3000);
    await asAdmin((q) => q("update public.organizations set status = 'suspended' where id = $1", [a.org]));
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [a.org]));
    expect(await balance(a.org)).toBe(3000);
    await asAdmin(async (q) => {
      await q("select set_config('app.billing_cancel_step', $1, true)", [a.org]);
      await q("update public.organizations set status = 'cancelled' where id = $1", [a.org]);
    });
    expect(await balance(a.org)).toBe(3000);
    await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [a.org]));
    await asAdmin((q) => q("update public.organizations set status = 'cancelled' where id = $1", [a.org]));
    expect(await balance(a.org)).toBe(0);
    const b = await paidOrg("wa06-clear-b");
    await load(b.org, 3000);
    await asAdmin((q) => q("update public.organizations set deleted_at = now() where id = $1", [b.org]));
    expect(await balance(b.org)).toBe(0);
    expect(await asAdmin((q) => count(q, "select 1 from app.whatsapp_balance_movements where organization_id = $1 and kind = 'clear'", [b.org]))).toBe(1);
  });

  describe("buying a wallet pack through the billing layer (fake provider)", () => {
    const ciphertext = `ps1.1.${"a".repeat(16)}.${"b".repeat(40)}.${"c".repeat(22)}`;
    const withMethod = (org: string) =>
      asAdmin((q) =>
        q(
          `insert into app.billing_accounts (organization_id, provider, token_ciphertext, token_ref, card_last4, card_exp_month, card_exp_year, token_set_at)
           values ($1, 'fake', $2, gen_random_uuid(), '4242', 12, 2030, now())
           on conflict (organization_id) do update set provider = excluded.provider, token_ciphertext = excluded.token_ciphertext,
             token_ref = excluded.token_ref, card_last4 = excluded.card_last4, card_exp_month = excluded.card_exp_month,
             card_exp_year = excluded.card_exp_year, token_set_at = excluded.token_set_at`,
          [org, ciphertext],
        ),
      );
    const quote = (u: U, org: string, amount: number) =>
      asUser(u.id, async (q) => (await one<{ r: Answer }>(q, "select public.billing_whatsapp_pack_quote($1, $2) as r", [org, amount])).r);
    const begin = (u: U, org: string, amount: number, total: number, key = randomUUID()) =>
      asUser(u.id, async (q) => (await one<{ r: Answer }>(q, "select public.billing_whatsapp_pack_begin($1, $2, $3, $4) as r", [org, key, amount, total])).r);
    const hint = async (p: Promise<unknown>) => {
      const e = await pgError(p);
      return e.hint ?? e.code;
    };
    const claimCharge = async (request: string): Promise<Job> => {
      const jobId = (await asAdmin((q) => one<{ j: string }>(q, "select job_id as j from app.billing_requests where id = $1", [request]))).j;
      await asAdmin(async (q) => {
        await q("update app.jobs set next_run_at = now() - interval '1 second' where id = $1", [jobId]);
        await q("update app.job_kind_seen set last_claimed_at = now() where kind = 'billing.charge'");
      });
      const rows = await asService(async (q) => (await one<{ r: Job[] }>(q, "select public.claim_jobs(array['billing.charge'], 100) as r")).r);
      for (const other of rows.filter((x) => x.id !== jobId)) await asService((q) => q("select public.finish_job($1, $2, false, null, false, false)", [other.id, other.lease]));
      const job = rows.find((x) => x.id === jobId);
      if (!job) throw new Error("not claimed");
      return job;
    };
    const claim = (job: Job) => asService(async (q) => (await one<{ r: Answer }>(q, "select public.billing_claim($1, $2) as r", [job.id, job.lease])).r);
    const record = (job: Job, answer: Answer) =>
      asService(async (q) => (await one<{ r: Answer }>(q, "select public.billing_record($1, $2, $3) as r", [job.id, job.lease, JSON.stringify(answer)])).r);

    beforeAll(async () => {
      await asAdmin((q) => q("update app.whatsapp_wallet_settings set packs = array[5000, 20000]::bigint[] where id"));
    });

    it("quotes the amount plus VAT for owners and admins; an amount not on sale is refused", async () => {
      const { owner, admin, org } = await paidOrg("wa06-buy-a");
      const member = await addMember(org, owner.id, "member", "wa06-buy-a-member");
      const q1 = await quote(admin, org, 5000);
      expect(q1).toMatchObject({ allowed: true, amount_agorot: 5000, net_agorot: 5000 });
      expect((q1.total_agorot as number) - 5000).toBe(q1.vat_agorot);
      expect(await quote(member, org, 5000)).toEqual({ allowed: false });
      expect(await quote(owner, org, 7000)).toEqual({ allowed: true, refused: "billing:whatsapp_pack" });
    });

    it("only the owner buys, with a saved method, at the price shown; paid = loaded once, an invoice, never a reopen", async () => {
      const { owner, admin, org } = await paidOrg("wa06-buy-b");
      const total = (await quote(owner, org, 5000)).total_agorot as number;
      expect(await hint(begin(admin, org, 5000, total))).toBe("billing:owner");
      expect(await hint(begin(owner, org, 5000, total))).toBe("billing:no_method");
      await withMethod(org);
      expect(await hint(begin(owner, org, 5000, total + 1))).toBe("billing:price_changed");
      expect(await hint(begin(owner, org, 7000, total))).toBe("billing:whatsapp_pack");
      const key = randomUUID();
      const r = await begin(owner, org, 5000, total, key);
      expect(r.status).toBe("pending");
      expect((await begin(owner, org, 5000, total, key)).request_id).toBe(r.request_id);
      expect(await hint(begin(owner, org, 20000, (await quote(owner, org, 20000)).total_agorot as number))).toBe("billing:busy");
      expect(await asAdmin((q) => count(q, "select 1 from public.audit_log where organization_id = $1 and action = 'billing_whatsapp_pack'", [org]))).toBe(1);

      const job = await claimCharge(r.request_id as string);
      expect(await claim(job)).toMatchObject({ mode: "charge", amount_agorot: total, description: "טעינת ארנק הודעות WhatsApp של Mexuz, ₪ 50.00" });
      const paid = await record(job, { mode: "charge", ok: true, provider_payment_id: `fake_charge_${randomUUID().slice(0, 8)}` });
      expect(paid.status).toBe("invoice");
      expect(await balance(org)).toBe(5000);
      await asAdmin((q) => q("select app.billing_apply_paid(r) from app.billing_requests r where r.id = $1", [r.request_id]));
      expect(await balance(org)).toBe(5000);
      const mv = await asAdmin((q) => q<{ kind: string; actor: string }>("select kind, actor_id::text as actor from app.whatsapp_balance_movements where organization_id = $1", [org]));
      expect(mv.rows).toEqual([{ kind: "purchase", actor: owner.id }]);
      expect(await asAdmin((q) => count(q, "select 1 from app.billing_invoices where request_id = $1", [r.request_id]))).toBe(1);
      expect(await asAdmin((q) => count(q, "select 1 from app.platform_log where action = 'whatsapp.purchase' and organization_id = $1", [org]))).toBe(1);

      // a paid wallet pack never reopens a business closed for payment
      const c = await paidOrg("wa06-buy-c");
      await asAdmin(async (q) => {
        await q("select app.billing_close_for_payment($1)", [c.org]);
        const req = await one<{ id: string }>(
          q,
          `insert into app.billing_requests (organization_id, kind, purpose, status, whatsapp_pack_agorot, net_agorot, vat_rate_bp, vat_agorot, total_agorot, provider)
           values ($1, 'charge', 'whatsapp_pack', 'paid', 5000, 5000, 1800, 900, 5900, 'fake') returning id`,
          [c.org],
        );
        await q("select app.billing_apply_paid(r) from app.billing_requests r where r.id = $1", [req.id]);
      });
      expect(await asAdmin(async (q) => (await one<{ s: string }>(q, "select status::text as s from public.organizations where id = $1", [c.org])).s)).toBe("read_only");
      expect(await balance(c.org)).toBe(5000);
    });

    it("refused while a cancel is scheduled, without the inbox in the plan, and its charge is refused once closed", async () => {
      const { owner, org } = await paidOrg("wa06-buy-d");
      await withMethod(org);
      const total = (await quote(owner, org, 5000)).total_agorot as number;
      await asAdmin((q) => q("update public.subscriptions set cancel_at_period_end = true where organization_id = $1", [org]));
      expect(await hint(begin(owner, org, 5000, total))).toBe("billing:cancel_scheduled");
      await asAdmin((q) => q("update public.subscriptions set cancel_at_period_end = false, feature_overrides = '{\"whatsapp_inbox\": false}'::jsonb where organization_id = $1", [org]));
      expect(await hint(begin(owner, org, 5000, total))).toBe("feature:whatsapp_inbox");
      await asAdmin((q) => q("update public.subscriptions set feature_overrides = '{}'::jsonb where organization_id = $1", [org]));
      const r = await begin(owner, org, 5000, total);
      await asAdmin((q) => q("select app.billing_close_for_payment($1)", [org]));
      expect(await hint(begin(owner, org, 5000, total))).toBe("billing:whatsapp_pack_closed");
      const job = await claimCharge(r.request_id as string);
      expect(await claim(job)).toEqual({ refused: "billing:closed" });
      expect(await balance(org)).toBeNull();
    });

    it("a failed wallet charge tells the owners in its own words; the platform list filters by the purpose", async () => {
      const { owner, org } = await paidOrg("wa06-buy-e");
      const titles = await asAdmin(async (q) => {
        for (const [status, code] of [["failed", "card_declined"], ["failed", "secret_key_missing"], ["unrecorded", "retries_spent"]]) {
          const r = await one<{ id: string }>(
            q,
            `insert into app.billing_requests (organization_id, kind, purpose, status, whatsapp_pack_agorot, net_agorot, vat_rate_bp, vat_agorot, total_agorot, provider, requested_by)
             values ($1, 'charge', 'whatsapp_pack', 'released', 5000, 5000, 1800, 900, 5900, 'fake', $2) returning id`,
            [org, owner.id],
          );
          await q("select app.billing_charge_end(r, $2, $3) from app.billing_requests r where r.id = $1", [r.id, status, code]);
        }
        return (await q<{ t: string; b: string }>("select title as t, body as b from public.notifications where organization_id = $1", [org])).rows;
      });
      expect(titles.map((n) => n.t).sort()).toEqual(["החיוב על טעינת ארנק ה-WhatsApp לא עבר", "ארנק ה-WhatsApp לא נטען", "אנחנו בודקים חיוב של טעינת ארנק WhatsApp"].sort());
      for (const n of titles) expect(`${n.t} ${n.b}`).not.toContain("המנוי");
      const listed = await asMfaUser(finance.id, async (q) => (await one<{ r: Answer }>(q, "select public.platform_billing_requests(null, 'whatsapp_pack', $1) as r", [org])).r);
      expect((listed.items as Answer[]).map((i) => [i.purpose, i.whatsapp_pack_agorot])).toEqual([
        ["whatsapp_pack", 5000],
        ["whatsapp_pack", 5000],
        ["whatsapp_pack", 5000],
      ]);
    });

    it("a wallet request names no plan, period or SMS pack, and its net is its amount", async () => {
      const { org } = await paidOrg("wa06-buy-f");
      const bad = await pgError(
        asAdmin((q) =>
          q(
            `insert into app.billing_requests (organization_id, kind, purpose, status, whatsapp_pack_agorot, net_agorot, vat_rate_bp, vat_agorot, total_agorot, provider)
             values ($1, 'charge', 'whatsapp_pack', 'pending', 5000, 4000, 1800, 720, 4720, 'fake')`,
            [org],
          ),
        ),
      );
      expect(bad.code).toBe("23514");
      const both = await pgError(
        asAdmin((q) =>
          q(
            `insert into app.billing_requests (organization_id, kind, purpose, status, whatsapp_pack_agorot, sms_pack, net_agorot, vat_rate_bp, vat_agorot, total_agorot, provider)
             values ($1, 'charge', 'whatsapp_pack', 'pending', 5000, 300, 5000, 1800, 900, 5900, 'fake')`,
            [org],
          ),
        ),
      );
      expect(both.code).toBe("23514");
      // review 1: a wallet request always names its net and its total
      for (const [net, total] of [["null", "5900"], ["5000", "null"]]) {
        const missing = await pgError(
          asAdmin((q) =>
            q(
              `insert into app.billing_requests (organization_id, kind, purpose, status, whatsapp_pack_agorot, net_agorot, vat_rate_bp, vat_agorot, total_agorot, provider)
               values ($1, 'charge', 'whatsapp_pack', 'pending', 5000, ${net}, 1800, 900, ${total}, 'fake')`,
              [org],
            ),
          ),
        );
        expect(missing.code).toBe("23514");
      }
    });
  });
});

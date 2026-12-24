import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asMfaUser, asService, asUser, closePool, count, createOrg, createUser, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = Record<string, unknown>;
type Job = { id: string; lease: string; kind: string; organization_id: string; payload: Answer };

const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
const orgStatus = (o: string) => asAdmin(async (q) => (await one<{ s: string }>(q, "select status::text as s from public.organizations where id = $1", [o])).s);

async function paidOrg(label: string) {
  const owner = await createUser(`${label}-owner`);
  const org = await createOrg(owner.id, `עסק ${label}`);
  const admin = await addMember(org, owner.id, "admin", `${label}-admin`);
  const member = await addMember(org, owner.id, "member", `${label}-member`);
  await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
  return { owner, admin, member, org };
}

// ---------------------------------------------------------------------------------------------------------------------
// BIL-13 (owner (822) א): AI credit packs bought by the owner through the billing layer (021627)
// ---------------------------------------------------------------------------------------------------------------------
describe("BIL-13: AI credit packs (021627)", () => {
  const ciphertext = `ps1.1.${"a".repeat(16)}.${"b".repeat(40)}.${"c".repeat(22)}`;
  let staff: U, support: U, finance: U;
  let hadFake: string | null = null;
  let savedEffective: string | null = null;

  beforeAll(async () => {
    staff = await createUser("aipack-platform-owner");
    support = await createUser("aipack-platform-support");
    finance = await createUser("aipack-platform-finance");
    await asAdmin(async (q) => {
      for (const [u, role] of [[staff, "owner"], [support, "support"], [finance, "finance"]] as const) {
        await q("insert into app.platform_staff (user_id, role) values ($1, $2) on conflict (user_id) do update set role = excluded.role", [u.id, role]);
      }
      hadFake = (await q<{ v: string }>("select value as v from app.settings where key = 'billing_fake'")).rows[0]?.v ?? null;
      await q("insert into app.settings (key, value) values ('billing_fake', 'on') on conflict (key) do update set value = excluded.value");
      savedEffective = (await q<{ d: string }>("select effective_from::text as d from public.subprocessors where id = (select subprocessor_id from app.ai_processor_entry)")).rows[0]?.d ?? null;
      // (714) ב: AI opens only once its subprocessor entry is in force; move its day back (tests/db/469 covers the wait)
      await q("set local session_replication_role = replica");
      await q("update public.subprocessors set effective_from = current_date - 1 where id = (select subprocessor_id from app.ai_processor_entry)");
    });
  });
  afterAll(async () => {
    await asAdmin(async (q) => {
      await q("delete from app.platform_staff where user_id = any($1::uuid[])", [[staff.id, support.id, finance.id]]);
      await q("delete from app.ai_pack_prices");
      if (hadFake === null) await q("delete from app.settings where key = 'billing_fake'");
      else await q("update app.settings set value = $1 where key = 'billing_fake'", [hadFake]);
      if (savedEffective !== null) {
        await q("set local session_replication_role = replica");
        await q("update public.subprocessors set effective_from = $1::date where id = (select subprocessor_id from app.ai_processor_entry)", [savedEffective]);
      }
    });
  });

  const setPrice = (credits: number, price: number | null) => asMfaUser(staff.id, (q) => q("select public.platform_set_ai_pack_price($1, $2)", [credits, price]));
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
  const quote = (u: U, org: string, credits: number) =>
    asUser(u.id, async (q) => (await one<{ r: Answer }>(q, "select public.billing_ai_pack_quote($1, $2) as r", [org, credits])).r);
  const packs = (u: U, org: string) => asUser(u.id, async (q) => (await one<{ r: Answer }>(q, "select public.billing_ai_packs($1) as r", [org])).r);
  const begin = (u: U, org: string, credits: number, total: number, key = randomUUID()) =>
    asUser(u.id, async (q) => (await one<{ r: Answer }>(q, "select public.billing_ai_pack_begin($1, $2, $3, $4) as r", [org, key, credits, total])).r);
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
  const setAiQuota = (org: string, n: number) =>
    asAdmin((q) =>
      q(
        "update public.subscriptions set limit_overrides = coalesce(limit_overrides, '{}'::jsonb) || jsonb_build_object('ai_credits_per_month', $2::int, 'ai_credits_per_user_per_month', 0) where organization_id = $1",
        [org, n],
      ),
    );
  const enableAi = (org: string, owner: U) =>
    asUser(owner.id, (q) => q("insert into public.ai_settings (organization_id, enabled) values ($1, true) on conflict (organization_id) do update set enabled = true", [org]));
  const take = (u: U, org: string, action = "record_summary") =>
    asUser(u.id, async (q) => (await one<{ r: Answer }>(q, "select public.ai_credit_take($1, $2) as r", [org, action])).r);
  const balance = (org: string) =>
    asAdmin(async (q) => (await q<{ b: number }>("select balance as b from app.ai_credit_balances where organization_id = $1", [org])).rows[0]?.b ?? null);
  const monthUsed = (org: string) =>
    asAdmin(async (q) => (await q<{ c: number }>("select credits as c from app.ai_usage_months where organization_id = $1 and month = app.ai_month($1)", [org])).rows[0]?.c ?? 0);
  const grant = (org: string, credits: number) => asAdmin((q) => q("select app.ai_credit_move($1, 'grant', $2, null, null, 'test')", [org, credits]));

  it("only the platform owner sets prices (logged); staff read them; the table starts empty; caps hold", async () => {
    expect(await asAdmin((q) => count(q, "select 1 from app.ai_pack_prices"))).toBe(0);
    expect((await pgError(asMfaUser(support.id, (q) => q("select public.platform_set_ai_pack_price(200, 2900)")))).code).toBe("42501");
    expect((await pgError(asMfaUser(finance.id, (q) => q("select public.platform_set_ai_pack_price(200, 2900)")))).code).toBe("42501");
    expect(await hint(setPrice(5, 2900))).toBe("ai_pack:size");
    expect(await hint(setPrice(200, 50))).toBe("ai_pack:price");
    for (const [i, n] of [100, 200, 300, 400, 500].entries()) await setPrice(n, 1000 + i);
    expect(await hint(setPrice(600, 2000))).toBe("ai_pack:max");
    await setPrice(500, null);
    await setPrice(600, 2000);
    const read = await asMfaUser(finance.id, async (q) => (await one<{ r: Answer }>(q, "select public.platform_ai_pack_prices() as r")).r);
    expect((read.packs as Answer[]).map((p) => [p.credits, p.price_agorot])).toEqual([[100, 1000], [200, 1001], [300, 1002], [400, 1003], [500, null], [600, 2000]]);
    expect(await asAdmin((q) => count(q, "select 1 from app.platform_log where action = 'ai_pack.price'"))).toBeGreaterThanOrEqual(7);
    await asAdmin((q) => q("delete from app.ai_pack_prices"));
  });

  it("no price: nothing is on sale and nothing can be bought", async () => {
    const { owner, admin, member, org } = await paidOrg("aipack-a");
    expect(await packs(admin, org)).toMatchObject({ allowed: true, packs: [], balance: 0 });
    expect(await packs(member, org)).toEqual({ allowed: false });
    expect(await quote(owner, org, 1000)).toEqual({ allowed: true, refused: "billing:ai_pack" });
    await withMethod(org);
    expect(await hint(begin(owner, org, 1000, 14042))).toBe("billing:ai_pack");
  });

  it("quotes with VAT; only the owner buys, with a saved method, at the price shown; a paid pack loads once, never expires", async () => {
    await setPrice(200, 2900);
    const { owner, admin, member, org } = await paidOrg("aipack-b");
    const q1 = await quote(admin, org, 200);
    expect(q1).toMatchObject({ allowed: true, credits: 200, net_agorot: 2900 });
    expect((q1.total_agorot as number) - (q1.net_agorot as number)).toBe(q1.vat_agorot);
    expect(await quote(member, org, 200)).toEqual({ allowed: false });
    const total = q1.total_agorot as number;
    expect(await hint(begin(admin, org, 200, total))).toBe("billing:owner");
    expect(await hint(begin(owner, org, 200, total))).toBe("billing:no_method");
    await withMethod(org);
    expect(await hint(begin(owner, org, 200, total + 1))).toBe("billing:price_changed");
    const key = randomUUID();
    const r = await begin(owner, org, 200, total, key);
    expect(r.status).toBe("pending");
    expect((await begin(owner, org, 200, total, key)).request_id).toBe(r.request_id);
    expect(await hint(begin(owner, org, 200, total))).toBe("billing:busy");
    const job = await claimCharge(r.request_id as string);
    expect(await claim(job)).toMatchObject({ mode: "charge", amount_agorot: total, description: "חבילת קרדיטי AI של Mexuz, 200 קרדיטים" });
    expect((await record(job, { mode: "charge", ok: true, provider_payment_id: `fake_charge_${randomUUID().slice(0, 8)}` })).status).toBe("invoice");
    expect(await balance(org)).toBe(200);
    await asAdmin((q) => q("select app.billing_apply_paid(r) from app.billing_requests r where r.id = $1", [r.request_id]));
    expect(await balance(org)).toBe(200);
    // review: the worker claiming the already-paid request again grants nothing more
    await asAdmin((q) =>
      q("update app.jobs set status = 'queued', lease_id = null, locked_until = null, next_run_at = now() where id = (select job_id from app.billing_requests where id = $1)", [r.request_id]),
    );
    const again = await claimCharge(r.request_id as string);
    const second = await claim(again);
    expect(second.mode === "charge").toBe(false);
    expect(await balance(org)).toBe(200);
    expect(await asAdmin((q) => count(q, "select 1 from app.billing_ai_grants where request_id = $1", [r.request_id]))).toBe(1);
    expect(await asAdmin((q) => count(q, "select 1 from app.ai_credit_movements where organization_id = $1 and kind = 'purchase'", [org]))).toBe(1);
    expect(await asAdmin((q) => count(q, "select 1 from app.platform_log where action = 'ai.purchase' and organization_id = $1", [org]))).toBe(1);
    const listed = await packs(owner, org);
    expect(listed).toMatchObject({ balance: 200 });
    expect((listed.movements as Answer[]).map((m) => [m.kind, m.amount])).toEqual([["purchase", 200]]);
    // nothing ties the balance to a month
    expect(await asAdmin((q) => count(q, "select 1 from information_schema.columns where table_schema = 'app' and table_name = 'ai_credit_balances' and column_name = 'month'"))).toBe(0);
  });

  it("an action uses the plan's included credits first, then one bought credit per action of any kind; give-backs return to the source", async () => {
    const { owner, member, org } = await paidOrg("aipack-c");
    await setAiQuota(org, 3);
    await enableAi(org, owner);
    // every action weighs 1 credit today (app.ai_action_credits); a bought credit pays for one action of any kind
    const light = "record_summary";
    const heavy = "draft_message";
    for (let i = 0; i < 3; i += 1) expect((await take(member, org, light)).paid_from).toBe("plan");
    expect(await hint(take(member, org, light))).toBe("limit:ai_credits");
    await grant(org, 2);
    const a = await take(member, org, heavy);
    expect(a).toMatchObject({ ok: true, credits: 1, paid_from: "bought", credits_left: 0, bought_left: 1 });
    expect(await monthUsed(org)).toBe(3);
    // a give-back returns the bought credit to the balance, once
    const back = await asUser(member.id, async (q) =>
      (await one<{ r: Answer }>(q, "select public.ai_usage_finish($1, $2, $3, 'not_sent') as r", [org, a.usage_id, a.finish_token])).r,
    );
    expect(back).toEqual({ ok: true });
    expect(await balance(org)).toBe(2);
    expect(await monthUsed(org)).toBe(3);
    // an expired reservation of a bought credit goes back to the balance too
    const b = await take(member, org, light);
    expect(b.paid_from).toBe("bought");
    await asAdmin(async (q) => {
      await q("update public.ai_usage_log set created_at = now() - interval '1 hour' where id = $1", [b.usage_id]);
      await q("select app.ai_usage_expire($1, 100)", [org]);
    });
    expect(await balance(org)).toBe(2);
    const returned = (id: unknown) =>
      asAdmin(async (q) => (await one<{ r: boolean }>(q, "select credits_returned as r from public.ai_usage_log where id = $1", [id])).r);
    expect(await returned(a.usage_id)).toBe(true);
    expect(await returned(b.usage_id)).toBe(true);
    // review: a POSITIVE balance cleared after a charge gets nothing back, and the row says it was not returned
    const c = await take(member, org, light);
    const d = await take(member, org, light);
    expect(await balance(org)).toBe(0);
    await grant(org, 4);
    await asAdmin((q) => q("select app.ai_credit_clear($1, 'test')", [org]));
    await asUser(member.id, (q) => q("select public.ai_usage_finish($1, $2, $3, 'not_sent')", [org, c.usage_id, c.finish_token]));
    expect(await balance(org)).toBe(0);
    expect(await returned(c.usage_id)).toBe(false);
    // and the same for an expired reservation of a charge made before the clear
    await asAdmin(async (q) => {
      await q("update public.ai_usage_log set created_at = now() - interval '1 hour' where id = $1", [d.usage_id]);
      await q("select app.ai_usage_expire($1, 100)", [org]);
    });
    expect(await balance(org)).toBe(0);
    expect(await returned(d.usage_id)).toBe(false);
    const summary = await asUser(owner.id, async (q) => (await one<{ r: Answer }>(q, "select public.ai_usage_summary($1) as r", [org])).r);
    expect(summary).toMatchObject({ quota: 3, used: 3, bought_balance: 0, bought_used: 2 });
    // the automations' cap is still 20% of the plan's quota
    expect(summary.automation_cap).toBe(0);
  });

  it("(856) ג: owners hear at 20% of the last load and at 0, once each until the next load; (857) ג: no 'stop' notice while bought credits remain", async () => {
    const { owner, admin, member, org } = await paidOrg("aipack-n");
    await setAiQuota(org, 1);
    await enableAi(org, owner);
    const titles = (u: U) =>
      asAdmin(async (q) =>
        (await q<{ t: string }>("select title as t from public.notifications where organization_id = $1 and user_id = $2 order by created_at, id", [org, u.id])).rows.map((r) => r.t),
      );
    await asAdmin((q) => q("select app.ai_credit_move($1, 'purchase', 10, null, null, null)", [org]));
    // the included credit is used up while bought credits remain: no 'stop' notice
    await take(member, org);
    expect(await titles(owner)).toEqual([]);
    // delta review: the first action paid from bought credits marks the month (the 100% rule), still without a notice
    const warned = () =>
      asAdmin(async (q) => (await one<{ w: string | null }>(q, "select warned_100_at::text as w from app.ai_usage_months where organization_id = $1 and month = app.ai_month($1)", [org])).w);
    await asAdmin((q) => q("update app.ai_usage_months set warned_100_at = null, warned_80_at = null where organization_id = $1", [org]));
    expect((await take(member, org)).paid_from).toBe("bought");
    expect(await warned()).not.toBeNull();
    expect(await titles(owner)).toEqual([]);
    // 10 -> 9 above; 9 -> 2: at 20% (2), one low notice
    for (let i = 0; i < 7; i += 1) expect((await take(member, org)).paid_from).toBe("bought");
    expect(await titles(owner)).toEqual(["נשארו מעט קרדיטי AI שנרכשו"]);
    await take(member, org);
    expect(await titles(owner)).toEqual(["נשארו מעט קרדיטי AI שנרכשו"]);
    await take(member, org);
    expect(await titles(owner)).toEqual(["נשארו מעט קרדיטי AI שנרכשו", "קרדיטי ה-AI של החודש נגמרו"]);
    // delta review (857) ג: with the included credits used up, the 0 notice says AI has stopped, once
    const stop = await asAdmin(async (q) =>
      (await q<{ b: string }>("select body as b from public.notifications where organization_id = $1 and user_id = $2 and title = 'קרדיטי ה-AI של החודש נגמרו'", [org, owner.id])).rows,
    );
    expect(stop).toHaveLength(1);
    expect(stop[0].b).toContain("נעצרות");
    expect(stop[0].b).not.toContain("ממשיכות");
    expect(await hint(take(member, org))).toBe("limit:ai_credits");
    expect(await titles(owner)).toHaveLength(2);
    // owners only, never admins
    expect(await titles(admin)).toEqual([]);
    // a new load re-arms them
    await asAdmin((q) => q("select app.ai_credit_move($1, 'purchase', 5, null, null, null)", [org]));
    for (let i = 0; i < 5; i += 1) await take(member, org);
    expect((await titles(owner)).slice(2)).toEqual(["נשארו מעט קרדיטי AI שנרכשו", "קרדיטי ה-AI של החודש נגמרו"]);
  });

  it("(857) ג: the monthly 'stop' notice goes when the included credits run out and no bought credit is left", async () => {
    const { owner, member, org } = await paidOrg("aipack-s");
    await setAiQuota(org, 1);
    await enableAi(org, owner);
    await take(member, org);
    const titles = await asAdmin(async (q) =>
      (await q<{ t: string }>("select title as t from public.notifications where organization_id = $1 and user_id = $2", [org, owner.id])).rows.map((r) => r.t),
    );
    expect(titles).toEqual(["קרדיטי ה-AI של החודש נגמרו"]);
  });

  it("the balance changes only through its movements, which are frozen; cleared when the business is cancelled or deleted, not by BIL-10's step", async () => {
    const { org } = await paidOrg("aipack-d");
    await grant(org, 50);
    expect(await hint(asAdmin((q) => q("update app.ai_credit_balances set balance = 999 where organization_id = $1", [org])))).toBe("ai_credit_balance:movement");
    expect(await hint(asAdmin((q) => q("update app.ai_credit_movements set amount = 1 where organization_id = $1", [org])))).toBe("ai_credit_balance:movement");
    await asAdmin(async (q) => {
      await q("select set_config('app.billing_cancel_step', $1, true)", [org]);
      await q("update public.organizations set status = 'cancelled' where id = $1", [org]);
    });
    expect(await balance(org)).toBe(50);
    await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
    await asAdmin((q) => q("update public.organizations set status = 'cancelled' where id = $1", [org]));
    expect(await balance(org)).toBe(0);
    const { org: org2 } = await paidOrg("aipack-d2");
    await grant(org2, 5);
    await asAdmin((q) => q("update public.organizations set status = 'suspended' where id = $1", [org2]));
    expect(await balance(org2)).toBe(5);
    await asAdmin((q) => q("update public.organizations set deleted_at = now() where id = $1", [org2]));
    expect(await balance(org2)).toBe(0);
  });

  it("is refused while a cancel is scheduled, on a business that cannot work, before AI opens; never reopens a business", async () => {
    await setPrice(200, 2900);
    const { owner, org } = await paidOrg("aipack-e");
    await withMethod(org);
    const total = (await quote(owner, org, 200)).total_agorot as number;
    await asAdmin((q) => q("update public.subscriptions set cancel_at_period_end = true where organization_id = $1", [org]));
    expect(await hint(begin(owner, org, 200, total))).toBe("billing:cancel_scheduled");
    await asAdmin((q) => q("update public.subscriptions set cancel_at_period_end = false where organization_id = $1", [org]));
    const r = await begin(owner, org, 200, total);
    await asAdmin((q) => q("select app.billing_close_for_payment($1)", [org]));
    expect(await hint(begin(owner, org, 200, total))).toBe("billing:ai_pack_closed");
    const job = await claimCharge(r.request_id as string);
    expect(await claim(job)).toEqual({ refused: "billing:closed" });
    expect(await balance(org)).toBeNull();
    await asAdmin(async (q) => {
      const req = await one<{ id: string }>(
        q,
        `insert into app.billing_requests (organization_id, kind, purpose, status, ai_pack_credits, net_agorot, vat_rate_bp, vat_agorot, total_agorot, provider)
         values ($1, 'charge', 'ai_pack', 'paid', 200, 2900, 1800, 522, 3422, 'fake') returning id`,
        [org],
      );
      await q("select app.billing_apply_paid(r) from app.billing_requests r where r.id = $1", [req.id]);
    });
    expect(await orgStatus(org)).toBe("read_only");
    expect(await balance(org)).toBe(200);
    const { owner: o2, org: org2 } = await paidOrg("aipack-f");
    await asAdmin(async (q) => {
      await q("set local session_replication_role = replica");
      await q("update public.subprocessors set effective_from = current_date + 30 where id = (select subprocessor_id from app.ai_processor_entry)");
    });
    try {
      expect(await quote(o2, org2, 200)).toEqual({ allowed: true, refused: "ai:not_yet" });
    } finally {
      await asAdmin(async (q) => {
        await q("set local session_replication_role = replica");
        await q("update public.subprocessors set effective_from = current_date - 1 where id = (select subprocessor_id from app.ai_processor_entry)");
      });
    }
  });

  it("a failed pack charge tells the owners in a pack's own words; the platform list filters by purpose; the shape check holds", async () => {
    const { owner, org } = await paidOrg("aipack-g");
    const titles = await asAdmin(async (q) => {
      for (const [status, code] of [["failed", "card_declined"], ["failed", "secret_key_missing"], ["unrecorded", "retries_spent"]]) {
        const r = await one<{ id: string }>(
          q,
          `insert into app.billing_requests (organization_id, kind, purpose, status, ai_pack_credits, net_agorot, vat_rate_bp, vat_agorot, total_agorot, provider, requested_by)
           values ($1, 'charge', 'ai_pack', 'released', 200, 2900, 1800, 522, 3422, 'fake', $2) returning id`,
          [org, owner.id],
        );
        await q("select app.billing_charge_end(r, $2, $3) from app.billing_requests r where r.id = $1", [r.id, status, code]);
      }
      return (await q<{ t: string; b: string }>("select title as t, body as b from public.notifications where organization_id = $1", [org])).rows;
    });
    expect(titles.map((n) => n.t).sort()).toEqual(["החיוב על חבילת קרדיטי ה-AI לא עבר", "חבילת קרדיטי ה-AI לא נרכשה", "אנחנו בודקים חיוב של חבילת קרדיטי AI"].sort());
    for (const n of titles) expect(`${n.t} ${n.b}`).not.toContain("המנוי");
    const listed = await asMfaUser(finance.id, async (q) => (await one<{ r: Answer }>(q, "select public.platform_billing_requests(null, 'ai_pack', $1) as r", [org])).r);
    expect((listed.items as Answer[]).map((i) => [i.purpose, i.ai_pack_credits])).toEqual([["ai_pack", 200], ["ai_pack", 200], ["ai_pack", 200]]);
    const bad = await pgError(
      asAdmin((q) =>
        q(
          `insert into app.billing_requests (organization_id, kind, purpose, status, ai_pack_credits, sms_pack, net_agorot, vat_rate_bp, vat_agorot, total_agorot, provider)
           values ($1, 'charge', 'ai_pack', 'pending', 200, 300, 2900, 1800, 522, 3422, 'fake')`,
          [org],
        ),
      ),
    );
    expect(bad.code).toBe("23514");
  });
});

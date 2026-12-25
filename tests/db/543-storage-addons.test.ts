import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asMfaUser, asService, asUser, closePool, count, createOrg, createUser, insertLead, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = Record<string, unknown>;
type Job = { id: string; lease: string; kind: string; organization_id: string; payload: Answer };

const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
const GB = 1024 * 1024 * 1024;

// ---------------------------------------------------------------------------------------------------------------------
// BIL-13 storage add-ons (backlog 20א, owner (862) ג, (863) א, (864) א, (865) ב; 021632)
// ---------------------------------------------------------------------------------------------------------------------
describe("BIL-13: storage add-ons (021632)", () => {
  const ciphertext = `ps1.1.${"a".repeat(16)}.${"b".repeat(40)}.${"c".repeat(22)}`;
  let staff: U, support: U, finance: U;
  let hadFake: string | null = null;
  let seenAt: string | null = null;
  let plan: { key: string; monthly: number };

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
      one<{ key: string; monthly: number }>(
        q,
        "select key, price_monthly_agorot::int as monthly from public.plans where availability = 'available' and price_unit = 'seat' and price_monthly_agorot > 0 order by position limit 1",
      ),
    );
    expect(plan).toBeDefined();
  });
  afterAll(async () => {
    await asAdmin(async (q) => {
      await q("delete from app.platform_staff where user_id = any($1::uuid[])", [[staff.id, support.id, finance.id]]);
      await q("delete from app.storage_addon_price_history");
      await q("delete from app.storage_addon_prices");
      if (hadFake === null) await q("delete from app.settings where key = 'billing_fake'");
      else await q("update app.settings set value = $1 where key = 'billing_fake'", [hadFake]);
      await q("update app.job_kind_seen set last_claimed_at = $1::timestamptz where kind = 'billing.charge'", [seenAt]);
    });
  });

  // a business with a paid monthly period of 30 days, 20 of them left, a 1 GB storage cap of its own and three seats
  async function paidOrg(label: string, cycle: "monthly" | "annual" = "monthly") {
    const owner = await createUser(`${label}-owner`);
    const org = await createOrg(owner.id, `עסק ${label}`);
    const admin = await addMember(org, owner.id, "admin", `${label}-admin`);
    const member = await addMember(org, owner.id, "member", `${label}-member`);
    const total = cycle === "annual" ? 365 : 30;
    await asAdmin(async (q) => {
      await q("update public.organizations set status = 'active' where id = $1", [org]);
      await q(
        `update public.subscriptions set plan_key = $2, status = 'active', provider = 'fake', billing_cycle = $3::public.billing_cycle, seats = 3,
                current_period_start = app.billing_day_start(organization_id, app.billing_today(organization_id) - ($4::int - 20)),
                current_period_end = app.billing_day_start(organization_id, app.billing_today(organization_id) + 20),
                limit_overrides = coalesce(limit_overrides, '{}'::jsonb) || '{"storage_gb": 1}'::jsonb
          where organization_id = $1`,
        [org, plan.key, cycle, total],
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
  const quote = (u: U, org: string, gb: number | null) =>
    asUser(u.id, async (q) => (await one<{ r: Answer }>(q, "select public.billing_storage_addon_quote($1, $2) as r", [org, gb])).r);
  const choose = (u: U, org: string, gb: number | null, shown: number | null, key = randomUUID()) =>
    asUser(u.id, async (q) => (await one<{ r: Answer }>(q, "select public.billing_storage_addon_set($1, $2, $3, $4) as r", [org, key, gb, shown])).r);
  const limit = (org: string) =>
    asAdmin(async (q) => {
      const v = (await one<{ v: string | null }>(q, "select app.org_limit($1, 'storage_gb')::text as v", [org])).v;
      return v === null ? null : Number(v);
    });
  const quotaOk = (org: string, bytes: number) =>
    asAdmin(async (q) => (await one<{ ok: boolean }>(q, "select app.files_quota_ok($1, $2) as ok", [org, bytes])).ok);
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
  const pay = async (request: string) => {
    const job = await claimCharge(request);
    const c = await claim(job);
    expect(c.mode).toBe("charge");
    expect((await record(job, { mode: "charge", ok: true, provider_payment_id: `fake_charge_${randomUUID().slice(0, 8)}` })).status).toBe("invoice");
    return c;
  };
  // time passes to the end of the paid period: the period (and a change scheduled for its end) moves to today
  const periodEndsToday = (org: string) =>
    asAdmin(async (q) => {
      await q(
        "update public.subscriptions set current_period_end = app.billing_day_start(organization_id, app.billing_today(organization_id)), current_period_start = app.billing_day_start(organization_id, app.billing_today(organization_id) - 30) where organization_id = $1",
        [org],
      );
      await q("update app.storage_addons set next_from = app.billing_today(organization_id) where organization_id = $1 and next_from is not null", [org]);
    });
  const renewalOf = (org: string) =>
    asAdmin((q) =>
      one<{ id: string; gb: number | null; addon: number | null; net: number; seats: number; description: string }>(
        q,
        "select r.id, r.storage_addon_gb as gb, r.storage_addon_agorot::int as addon, r.net_agorot::int as net, r.seats, app.billing_description(r) as description from app.billing_requests r where r.organization_id = $1 and r.purpose = 'renewal' order by r.created_at desc limit 1",
        [org],
      ),
    );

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
    expect((read.sizes as Answer[]).map((p) => [p.gb, p.price_agorot, p.on_sale])).toEqual([
      [10, 1000, true], [20, 1001, true], [30, 1002, true], [40, 1003, true], [50, 1004, false], [60, 2000, true],
    ]);
    expect(await asAdmin((q) => count(q, "select 1 from app.platform_log where action = 'storage_addon.price'"))).toBeGreaterThanOrEqual(7);
    await asAdmin(async (q) => {
      await q("delete from app.storage_addon_price_history");
      await q("delete from app.storage_addon_prices");
    });
  });

  it("hidden until priced: nothing is on sale and nothing can be chosen", async () => {
    const { owner, admin, member, org } = await paidOrg("storage-a");
    await withMethod(org);
    expect(await addons(admin, org)).toMatchObject({ allowed: true, sizes: [], addon: null, plan_gb: 1, limit_gb: 1, refused: null });
    expect(await addons(member, org)).toEqual({ allowed: false });
    expect(await quote(owner, org, 10)).toMatchObject({ allowed: true, refused: "billing:storage_addon" });
    expect(await hint(choose(owner, org, 10, 1))).toBe("billing:storage_addon");
  });

  it("(862) ג adding is charged at once, prorated; nothing changes until it is paid; paid once; the limit then grows", async () => {
    await setPrice(10, 1900);
    await setPrice(50, 5900);
    const { owner, admin, member, org } = await paidOrg("storage-b");
    const q1 = await quote(admin, org, 10);
    // 30 days in the period, 20 left: 1900 x 20 / 30 = 1266.67, half up
    expect(q1).toMatchObject({ allowed: true, action: "add", gb: 10, net_agorot: 1267, total_days: 30, days_left: 20 });
    const total = q1.total_agorot as number;
    expect(total).toBe((q1.net_agorot as number) + (q1.vat_agorot as number));
    expect(await hint(choose(admin, org, 10, total))).toBe("billing:owner");
    expect(await hint(choose(member, org, 10, total))).toBe("billing:owner");
    expect(await hint(choose(owner, org, 10, total))).toBe("billing:no_method");
    await withMethod(org);
    expect(await hint(choose(owner, org, 10, total + 1))).toBe("billing:price_changed");
    const key = randomUUID();
    const r = await choose(owner, org, 10, total, key);
    expect(r.status).toBe("pending");
    expect((await choose(owner, org, 10, total, key)).request_id).toBe(r.request_id);
    expect(await hint(choose(owner, org, 50, 1))).toBe("billing:busy");
    // not in force before payment
    expect(await limit(org)).toBe(1);
    expect(await addons(owner, org)).toMatchObject({ addon: null, pending_gb: 10, busy: true });
    const c = await pay(r.request_id as string);
    expect(c).toMatchObject({ amount_agorot: total });
    expect(String(c.description)).toContain("תוספת אחסון של Mexuz, 10 GB");
    expect(await limit(org)).toBe(11);
    expect(await quotaOk(org, 5 * GB)).toBe(true);
    const usage = await asUser(owner.id, async (q) => (await one<{ r: Answer }>(q, "select public.org_plan_usage($1) as r", [org])).r);
    expect(Number((usage.usage as Answer[]).find((x) => x.key === "storage_gb")?.limit)).toBe(11);
    // applied once
    await asAdmin((q) => q("select app.billing_apply_paid(r) from app.billing_requests r where r.id = $1", [r.request_id]));
    expect(await asAdmin((q) => count(q, "select 1 from app.billing_storage_grants where request_id = $1", [r.request_id]))).toBe(1);
    expect(await asAdmin((q) => count(q, "select 1 from app.billing_invoices where request_id = $1", [r.request_id]))).toBe(1);
    // (864) א an upgrade pays the prorated difference
    const q2 = await quote(owner, org, 50);
    expect(q2).toMatchObject({ action: "upgrade", gb: 50, from_gb: 10, net_agorot: 2667 });
    const up = await choose(owner, org, 50, q2.total_agorot as number);
    await pay(up.request_id as string);
    expect(await limit(org)).toBe(51);
    expect(await addons(admin, org)).toMatchObject({ owner: false, addon: { gb: 50, next_gb: null }, limit_gb: 51, renewal_gb: 50, renewal_addon_net: 5900 });
    expect(await asAdmin((q) => count(q, "select 1 from public.audit_log where organization_id = $1 and action = 'billing_storage_addon'", [org]))).toBe(2);
  });

  it("a failed charge changes nothing and tells the owners; a refused claim ends the request", async () => {
    await setPrice(10, 1900);
    const { owner, org } = await paidOrg("storage-c");
    await withMethod(org);
    const q1 = await quote(owner, org, 10);
    const r = await choose(owner, org, 10, q1.total_agorot as number);
    const job = await claimCharge(r.request_id as string);
    expect((await claim(job)).mode).toBe("charge");
    await record(job, { mode: "charge", ok: false, code: "card_declined", final: true });
    expect(await limit(org)).toBe(1);
    expect(await asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and title = 'החיוב על תוספת האחסון לא עבר'", [org]))).toBe(1);
    // a cancel scheduled after the request: the claim refuses it, nothing changes
    const r2 = await choose(owner, org, 10, q1.total_agorot as number);
    await asAdmin((q) => q("update public.subscriptions set cancel_at_period_end = true where organization_id = $1", [org]));
    const job2 = await claimCharge(r2.request_id as string);
    expect(await claim(job2)).toEqual({ refused: "billing:closed" });
    expect(await limit(org)).toBe(1);
  });

  it("refusals: no paid period, a scheduled cancel, an uncapped plan, a closed business", async () => {
    await setPrice(10, 1900);
    const { owner, org } = await paidOrg("storage-d");
    await withMethod(org);
    await asAdmin((q) => q("update public.subscriptions set cancel_at_period_end = true where organization_id = $1", [org]));
    expect(await hint(choose(owner, org, 10, 1))).toBe("billing:cancel_scheduled");
    await asAdmin((q) => q("update public.subscriptions set cancel_at_period_end = false, provider = null where organization_id = $1", [org]));
    expect(await hint(choose(owner, org, 10, 1))).toBe("billing:storage_unpaid");
    await asAdmin((q) => q("update public.subscriptions set provider = 'fake', limit_overrides = limit_overrides || '{\"storage_gb\": null}'::jsonb where organization_id = $1", [org]));
    expect(await hint(choose(owner, org, 10, 1))).toBe("billing:storage_unlimited");
    await asAdmin((q) => q("update public.organizations set status = 'suspended' where id = $1", [org]));
    expect(await hint(choose(owner, org, 10, 1))).toBe("billing:closed");
  });

  it("(862) ג, (864) א removal or a smaller size waits for the period's end, no refund; the renewal bills the scheduled size and folds it", async () => {
    await setPrice(10, 1900);
    await setPrice(50, 5900);
    const { owner, org } = await paidOrg("storage-e");
    await withMethod(org);
    const q1 = await quote(owner, org, 50);
    await pay((await choose(owner, org, 50, q1.total_agorot as number)).request_id as string);
    const down = await choose(owner, org, 10, null);
    expect(down.status).toBe("scheduled");
    // still in force until the end of the period
    expect(await limit(org)).toBe(51);
    expect(await addons(owner, org)).toMatchObject({ addon: { gb: 50, next_gb: 10 }, renewal_gb: 10, renewal_addon_net: 1900 });
    expect(await asAdmin((q) => count(q, "select 1 from app.billing_requests where organization_id = $1 and purpose = 'storage_addon' and total_agorot < 0", [org]))).toBe(0);
    // choosing the size in force again cancels the scheduled change
    expect((await choose(owner, org, 50, null)).status).toBe("unscheduled");
    expect((await choose(owner, org, null, null)).status).toBe("scheduled");
    expect(await addons(owner, org)).toMatchObject({ addon: { gb: 50, next_gb: 0 }, renewal_gb: null, renewal_addon_net: 0 });
    // the period ends: the removal is in force from its day, the renewal bills no add-on and folds it
    await periodEndsToday(org);
    expect(await limit(org)).toBe(1);
    await asAdmin((q) => q("select app.queue_billing_renewals()"));
    const ren = await renewalOf(org);
    expect(ren).toMatchObject({ gb: null, addon: null, net: plan.monthly * ren.seats });
    await pay(ren.id);
    expect(await asAdmin(async (q) => (await one<{ gb: number | null; n: number | null }>(q, "select gb, next_gb as n from app.storage_addons where organization_id = $1", [org])))).toEqual({ gb: null, n: null });
    expect(await limit(org)).toBe(1);
  });

  it("a scheduled smaller size is billed by the renewal and becomes the size in force", async () => {
    await setPrice(10, 1900);
    await setPrice(50, 5900);
    const { owner, org } = await paidOrg("storage-f");
    await withMethod(org);
    const q1 = await quote(owner, org, 50);
    await pay((await choose(owner, org, 50, q1.total_agorot as number)).request_id as string);
    await choose(owner, org, 10, null);
    await periodEndsToday(org);
    await asAdmin((q) => q("select app.queue_billing_renewals()"));
    const ren = await renewalOf(org);
    expect(ren).toMatchObject({ gb: 10, addon: 1900, net: plan.monthly * ren.seats + 1900 });
    expect(ren.description).toContain("אחסון נוסף 10 GB");
    await pay(ren.id);
    expect(await limit(org)).toBe(11);
  });

  it("removal never deletes a file: over the new limit new uploads are refused until space is freed", async () => {
    await setPrice(10, 1900);
    const { owner, org } = await paidOrg("storage-g");
    await withMethod(org);
    // a tiny cap of its own (about 10 MB), so one file (at most 25 MB) passes it
    await asAdmin((q) => q("update public.subscriptions set limit_overrides = limit_overrides || '{\"storage_gb\": 0.01}'::jsonb where organization_id = $1", [org]));
    const q1 = await quote(owner, org, 10);
    await pay((await choose(owner, org, 10, q1.total_agorot as number)).request_id as string);
    const lead = await insertLead(owner.id, org);
    const file = await asAdmin(async (q) =>
      (await one<{ id: string }>(
        q,
        "insert into public.files (organization_id, lead_id, name, mime_type, size_bytes) values ($1, $2, 'גדול.pdf', 'application/pdf', $3) returning id",
        [org, lead, 20 * 1024 * 1024],
      )).id,
    );
    expect((await choose(owner, org, null, null)).status).toBe("scheduled");
    await periodEndsToday(org);
    expect(await asAdmin((q) => count(q, "select 1 from public.files where id = $1", [file]))).toBe(1);
    const e = await pgError(
      asAdmin((q) => q("insert into public.files (organization_id, lead_id, name, mime_type, size_bytes) values ($1, $2, 'עוד.pdf', 'application/pdf', 1000)", [org, lead])),
    );
    expect(e.hint).toBe("limit:storage_gb");
    // with no paid period running, a removal takes effect at once
    const { owner: o2, org: org2 } = await paidOrg("storage-g2");
    await withMethod(org2);
    const q2 = await quote(o2, org2, 10);
    await pay((await choose(o2, org2, 10, q2.total_agorot as number)).request_id as string);
    await asAdmin((q) => q("update public.subscriptions set provider = null where organization_id = $1", [org2]));
    expect((await choose(o2, org2, null, null)).status).toBe("removed");
    expect(await limit(org2)).toBe(1);
  });

  it("(863) א annual: 12 x the monthly price, prorated for the days left of the year", async () => {
    await setPrice(10, 1900);
    const { owner, org } = await paidOrg("storage-h", "annual");
    await withMethod(org);
    const q1 = await quote(owner, org, 10);
    // 1900 x 12 x 20 / 365 = 1249.3, half up
    expect(q1).toMatchObject({ action: "add", cycle: "annual", total_days: 365, days_left: 20, net_agorot: 1249 });
    const summary = await asUser(owner.id, async (q) => (await one<{ r: Answer }>(q, "select public.billing_quote($1, $2, 'annual', 3) as r", [org, plan.key])).r);
    expect(summary.storage_addon_net).toBe(0);
    await pay((await choose(owner, org, 10, q1.total_agorot as number)).request_id as string);
    const quoteAfter = await asUser(owner.id, async (q) => (await one<{ r: Answer }>(q, "select public.billing_quote($1, $2, 'annual', 3) as r", [org, plan.key])).r);
    expect(quoteAfter.storage_addon_net).toBe(1900 * 12);
    const s = await asUser(owner.id, async (q) => (await one<{ r: Answer }>(q, "select public.billing_summary($1) as r", [org])).r);
    expect(s.storage_addon).toMatchObject({ gb: 10, renewal_net: 1900 * 12 });
    await periodEndsToday(org);
    await asAdmin((q) => q("select app.queue_billing_renewals()"));
    expect(await renewalOf(org)).toMatchObject({ gb: 10, addon: 1900 * 12 });
  });

  it("(865) ב a price rise reaches holders' renewals 30 days later, with a notice now; a drop at once; new choices pay the list price", async () => {
    await setPrice(10, 1900);
    const { owner, org } = await paidOrg("storage-i");
    await withMethod(org);
    const q1 = await quote(owner, org, 10);
    await pay((await choose(owner, org, 10, q1.total_agorot as number)).request_id as string);
    await setPrice(10, 2500);
    expect(await asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and title = 'מחיר תוספת האחסון משתנה' and entity_type = 'subscription'", [org]))).toBe(1);
    const read = await addons(owner, org);
    expect(read).toMatchObject({ renewal_addon_net: 1900, price_change: { gb: 10, price_agorot: 2500 } });
    // a renewal queued before the 30 days pays the old price
    await periodEndsToday(org);
    await asAdmin((q) => q("select app.queue_billing_renewals()"));
    expect(await renewalOf(org)).toMatchObject({ gb: 10, addon: 1900 });
    // from the 30th day on, the new price
    expect(await asAdmin(async (q) => (await one<{ p: string }>(q, "select app.storage_addon_price_at(10, now() + interval '31 days')::text as p")).p)).toBe("2500");
    // a new choice pays the list price at once
    const { owner: o2, org: org2 } = await paidOrg("storage-i2");
    expect((await quote(o2, org2, 10)).price_agorot).toBe(2500);
    // a drop takes effect at once and supersedes the waiting rise
    await setPrice(10, 1500);
    expect(await asAdmin(async (q) => (await one<{ p: string }>(q, "select app.storage_addon_price_at(10, now() + interval '31 days')::text as p")).p)).toBe("1500");
    expect(await asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and title = 'מחיר תוספת האחסון משתנה'", [org]))).toBe(1);
    // taking a size off sale keeps holders' price
    await setPrice(10, null);
    expect(await asAdmin(async (q) => (await one<{ p: string }>(q, "select app.storage_addon_price_at(10, now())::text as p")).p)).toBe("1500");
    expect(((await addons(owner, org)).sizes as Answer[]).map((x) => x.gb)).not.toContain(10);
  });

  it("review of f720ff13: an add-on counts through its paid-through day + 3; a renewal or purchase that did not bill it ends it", async () => {
    await setPrice(10, 1900);
    const { owner, org } = await paidOrg("storage-l");
    await withMethod(org);
    const q1 = await quote(owner, org, 10);
    await pay((await choose(owner, org, 10, q1.total_agorot as number)).request_id as string);
    expect(await limit(org)).toBe(11);
    const paidThroughDaysAgo = (o: string, n: number) =>
      asAdmin((q) => q("update app.storage_addons set paid_through = app.billing_today(organization_id) - $2::int where organization_id = $1", [o, n]));
    // exactly 3 days (BIL-09's 3 tries in 3 days)
    await paidThroughDaysAgo(org, 2);
    expect(await limit(org)).toBe(11);
    // past the grace with no renewal queued although a usable method is saved: held back on our side, 30 days of grace
    await paidThroughDaysAgo(org, 3);
    expect(await limit(org)).toBe(11);
    // without a saved method no renewal could be queued: not our fault, it stops counting ('lapsed')
    await asAdmin((q) => q("delete from app.billing_accounts where organization_id = $1", [org]));
    expect(await limit(org)).toBe(1);
    expect((await addons(owner, org)).addon).toBeNull();
    expect(await asAdmin(async (q) => (await one<{ k: string }>(q, "select app.storage_addon_stop_kind($1) as k", [org])).k)).toBe("lapsed");
    await asAdmin((q) => q("select app.run_storage_addon_stop_notices()"));
    expect(await asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and body like '%התוספת הסתיימה כי המנוי לא חודש%'", [org]))).toBe(1);
    expect(await asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and body like '%30 יום%'", [org]))).toBe(0);
    await withMethod(org);
    // the customer's failed renewal ends it: the next try is billed without it, and once paid it does not come back
    await periodEndsToday(org);
    await asAdmin((q) => q("update app.storage_addons set paid_through = app.billing_today(organization_id) where organization_id = $1", [org]));
    await asAdmin((q) => q("select app.queue_billing_renewals()"));
    const r1 = await renewalOf(org);
    expect(r1.gb).toBe(10);
    const j1 = await claimCharge(r1.id);
    await claim(j1);
    expect((await record(j1, { mode: "charge", ok: false, code: "card_declined", final: true })).status).toBe("failed");
    // three days pass (the renewal's period and the subscription move with it; the try was yesterday)
    await asAdmin(async (q) => {
      await q("update app.storage_addons set paid_through = paid_through - 3 where organization_id = $1", [org]);
      await q("update app.billing_requests set period_start = period_start - 3, period_end = period_end - 3, from_period_end = from_period_end - 3, finished_at = now() - interval '1 day' where id = $1", [r1.id]);
      await q("update public.subscriptions set current_period_end = current_period_end - interval '3 days', current_period_start = current_period_start - interval '3 days' where organization_id = $1", [org]);
    });
    expect(await limit(org)).toBe(1);
    expect(await asAdmin(async (q) => (await one<{ n: number }>(q, "select app.storage_addon_renewal_gb($1, app.billing_today($1)) as n", [org])).n)).toBe(0);
    // the owners are told once, that it must be chosen again
    await asAdmin((q) => q("select app.run_storage_addon_stop_notices()"));
    await asAdmin((q) => q("select app.run_storage_addon_stop_notices()"));
    expect(await asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and title = 'תוספת האחסון לא נחשבת כרגע' and body like '%החידוש לא עבר%'", [org]))).toBe(1);
    await asAdmin((q) => q("select app.queue_billing_renewals()"));
    const r = await renewalOf(org);
    expect(r.id).not.toBe(r1.id);
    expect(r).toMatchObject({ gb: null, addon: null });
    await pay(r.id);
    expect(await asAdmin(async (q) => await one<{ gb: number | null; pt: string | null }>(q, "select gb, paid_through::text as pt from app.storage_addons where organization_id = $1", [org]))).toEqual({ gb: null, pt: null });
    expect(await limit(org)).toBe(1);
    // a purchase that starts a new paid period clears a held add-on too
    const { owner: o3, org: org3 } = await paidOrg("storage-l3");
    await withMethod(org3);
    const q3 = await quote(o3, org3, 10);
    await pay((await choose(o3, org3, 10, q3.total_agorot as number)).request_id as string);
    await asAdmin(async (q) => {
      const row = await one<{ id: string }>(
        q,
        `insert into app.billing_requests (organization_id, kind, purpose, status, plan_key, billing_cycle, seats, period_start, period_end, net_agorot, vat_rate_bp, vat_agorot, total_agorot, provider, finished_at)
         values ($1, 'charge', 'purchase', 'paid', $2, 'monthly', 3, app.billing_today($1), app.billing_today($1) + 30, 100, 1800, 18, 118, 'fake', now()) returning id`,
        [org3, plan.key],
      );
      await q("select app.billing_apply_paid(r) from app.billing_requests r where r.id = $1", [row.id]);
    });
    expect(await asAdmin(async (q) => await one<{ gb: number | null; n: number | null }>(q, "select gb, next_gb as n from app.storage_addons where organization_id = $1", [org3]))).toEqual({ gb: null, n: null });
    // a paid renewal that billed it keeps it, paid through the new period's end
    const { owner: o2, org: org2 } = await paidOrg("storage-l2");
    await withMethod(org2);
    const q2 = await quote(o2, org2, 10);
    await pay((await choose(o2, org2, 10, q2.total_agorot as number)).request_id as string);
    await periodEndsToday(org2);
    await asAdmin((q) => q("update app.storage_addons set paid_through = app.billing_today(organization_id) where organization_id = $1", [org2]));
    await asAdmin((q) => q("select app.queue_billing_renewals()"));
    const r2 = await renewalOf(org2);
    expect(r2.gb).toBe(10);
    await pay(r2.id);
    expect(await limit(org2)).toBe(11);
    expect(await asAdmin(async (q) => (await one<{ ok: boolean }>(q, "select a.paid_through = r.period_end as ok from app.storage_addons a join app.billing_requests r on r.id = $2 where a.organization_id = $1", [org2, r2.id])).ok)).toBe(true);
  });
  it("review 2, 3, 5: an upgrade during a pending rise pays from what holders pay; the rise starts on a business day; the notices", async () => {
    // a clean history for the size (earlier tests changed its price)
    await asAdmin((q) => q("delete from app.storage_addon_price_history where gb = 10"));
    await setPrice(10, 1900);
    await setPrice(50, 5900);
    const { owner, org } = await paidOrg("storage-m");
    await withMethod(org);
    const q1 = await quote(owner, org, 10);
    await pay((await choose(owner, org, 10, q1.total_agorot as number)).request_id as string);
    // a business with an open charge for the size is told too
    const { owner: o2, org: org2 } = await paidOrg("storage-m2");
    await withMethod(org2);
    const q2 = await quote(o2, org2, 10);
    expect((await choose(o2, org2, 10, q2.total_agorot as number)).status).toBe("pending");
    await setPrice(10, 2500);
    for (const o of [org, org2]) {
      expect(await asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and title = 'מחיר תוספת האחסון משתנה'", [o]))).toBe(1);
    }
    // the boundary: the start of an Israel day, at least 30 days after the change; a renewal from that business day pays it
    const b = await asAdmin((q) =>
      one<{ ok30: boolean; daystart: boolean; before: string; at: string; firstday: string }>(
        q,
        `select h.effective_from >= now() + interval '30 days' as ok30,
                (h.effective_from at time zone 'Asia/Jerusalem')::time = '00:00' as daystart,
                app.storage_addon_price_at(10, app.billing_day_start($1, app.storage_addon_first_day($1, h.effective_from) - 1))::text as before,
                app.storage_addon_price_at(10, app.billing_day_start($1, app.storage_addon_first_day($1, h.effective_from)))::text as at,
                to_char(app.storage_addon_first_day($1, h.effective_from), 'DD/MM/YYYY') as firstday
           from app.storage_addon_price_history h where h.gb = 10 and h.superseded_at is null and h.effective_from > now()`,
        [org],
      ),
    );
    expect(b).toMatchObject({ ok30: true, daystart: true, before: "1900", at: "2500" });
    expect(await asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and body like $2", [org, `%${b.firstday}%`]))).toBe(1);
    expect((await addons(owner, org)).price_change).toMatchObject({ gb: 10, price_agorot: 2500 });
    // the held size is priced at what its holders pay now (1900), the new size at its list price (5900)
    expect(await quote(owner, org, 50)).toMatchObject({ action: "upgrade", net_agorot: 2667 });
    // the rise is replaced by a drop: owner (871) ג, the drop applies at once with one notice (not a "cancelled" one too)
    await setPrice(10, 1700);
    expect(await asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and title = 'מחיר תוספת האחסון ירד' and body like '%חל מעכשיו%'", [org]))).toBe(1);
    expect(await asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and title = 'העלאת המחיר של תוספת האחסון בוטלה'", [org]))).toBe(0);
    expect((await addons(owner, org)).price_change).toBeNull();
    // staff count holders by the size in force
    const read = await asMfaUser(finance.id, async (q) => (await one<{ r: Answer }>(q, "select public.platform_storage_addon_prices() as r")).r);
    expect(((read.sizes as Answer[]).find((x) => x.gb === 10)?.holders as number) >= 1).toBe(true);
  });

  it("delta review 1: an upgrade credits what this period's add-on actually cost", async () => {
    await asAdmin((q) => q("delete from app.storage_addon_price_history where gb in (10, 50)"));
    await setPrice(10, 1900);
    await setPrice(50, 5900);
    // bought at the new list price during a pending rise: credited at 2500, not the 1900 holders still renew at
    await setPrice(10, 2500);
    const { owner, org } = await paidOrg("storage-p1");
    await withMethod(org);
    const q1 = await quote(owner, org, 10);
    expect(q1).toMatchObject({ action: "add", net_agorot: 1667 });
    await pay((await choose(owner, org, 10, q1.total_agorot as number)).request_id as string);
    expect(await quote(owner, org, 50)).toMatchObject({ action: "upgrade", net_agorot: 2267 });
    // a holder who paid 1900 keeps that credit after a rise took effect mid-period (not the 2500 now in force)
    await asAdmin((q) => q("delete from app.storage_addon_price_history where gb = 10"));
    await setPrice(10, 1900);
    const { owner: o2, org: org2 } = await paidOrg("storage-p2");
    await withMethod(org2);
    const q2 = await quote(o2, org2, 10);
    await pay((await choose(o2, org2, 10, q2.total_agorot as number)).request_id as string);
    await setPrice(10, 2500);
    await asAdmin((q) => q("update app.storage_addon_price_history set effective_from = now() - interval '1 hour' where gb = 10 and effective_from > now()"));
    expect(await asAdmin(async (q) => (await one<{ p: string }>(q, "select app.storage_addon_price_at(10, now())::text as p")).p)).toBe("2500");
    expect(await quote(o2, org2, 50)).toMatchObject({ action: "upgrade", net_agorot: 2667 });
    // a drop after the rise took effect: in force at once, and the renewal pays it
    await setPrice(10, 1700);
    expect(await asAdmin(async (q) => (await one<{ p: string }>(q, "select app.storage_addon_price_at(10, now())::text as p")).p)).toBe("1700");
    await periodEndsToday(org2);
    await asAdmin((q) => q("select app.queue_billing_renewals()"));
    expect(await renewalOf(org2)).toMatchObject({ gb: 10, addon: 1700 });
    await pay((await renewalOf(org2)).id);
    expect(await asAdmin(async (q) => (await one<{ p: string }>(q, "select paid_monthly_agorot::text as p from app.storage_addons where organization_id = $1", [org2])).p)).toBe("1700");
  });

  it("delta review 6: a renewal queued before the rise date pays the old price; holders through a scheduled smaller size are told", async () => {
    await asAdmin((q) => q("delete from app.storage_addon_price_history where gb in (10, 50)"));
    await setPrice(10, 1900);
    await setPrice(50, 5900);
    const { owner, org } = await paidOrg("storage-r1");
    await withMethod(org);
    const q1 = await quote(owner, org, 10);
    await pay((await choose(owner, org, 10, q1.total_agorot as number)).request_id as string);
    // a business holding 50 with 10 scheduled
    const { owner: o2, org: org2 } = await paidOrg("storage-r2");
    await withMethod(org2);
    const q2 = await quote(o2, org2, 50);
    await pay((await choose(o2, org2, 50, q2.total_agorot as number)).request_id as string);
    expect((await choose(o2, org2, 10, null)).status).toBe("scheduled");
    await setPrice(10, 2500);
    for (const o of [org, org2]) {
      expect(await asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and title = 'מחיר תוספת האחסון משתנה'", [o]))).toBe(1);
    }
    await periodEndsToday(org);
    await asAdmin((q) => q("select app.queue_billing_renewals()"));
    expect(await renewalOf(org)).toMatchObject({ gb: 10, addon: 1900 });
    // owner (871) ג: a drop reaches holders of the size in force and of a scheduled smaller size at once
    await setPrice(10, 1800);
    for (const o of [org, org2]) {
      expect(await asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and title = 'מחיר תוספת האחסון ירד'", [o]))).toBe(1);
    }
  });

  it("delta review 3: a rise starts at an Israel day start, at least 30 days on, also across a clock change", async () => {
    const at = (t: string) => asAdmin(async (q) => (await one<{ r: string }>(q, "select to_char(app.storage_addon_rise_from($1::timestamptz) at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI') as r", [t])).r);
    expect(await at("2027-01-10T10:00:00Z")).toBe("2027-02-09T22:00");
    // 23:30 in Israel on 1 March; summer time starts 26 March, so +30 days passes that midnight: the next day start
    expect(await at("2027-03-01T21:30:00Z")).toBe("2027-04-01T21:00");
  });

  it("review of f720ff13: past the grace it counts only while the renewal is open or failed on Mexuz's side, never past 30 days", async () => {
    await setPrice(10, 1900);
    const { owner, org } = await paidOrg("storage-g");
    await withMethod(org);
    const q1 = await quote(owner, org, 10);
    await pay((await choose(owner, org, 10, q1.total_agorot as number)).request_id as string);
    await periodEndsToday(org);
    await asAdmin((q) => q("update app.storage_addons set paid_through = app.billing_today(organization_id) where organization_id = $1", [org]));
    await asAdmin((q) => q("select app.queue_billing_renewals()"));
    const r = await renewalOf(org);
    const job = await claimCharge(r.id);
    expect((await claim(job)).mode).toBe("charge");
    // a failure on Mexuz's side (the token cannot be read): no further tries come
    expect((await record(job, { mode: "charge", ok: false, code: "token_unreadable", final: true })).status).toBe("failed");
    // time passes: n days after the paid-through day (the renewal's period moves with it)
    const daysAfter = (n: number) =>
      asAdmin(async (q) => {
        await q("update app.storage_addons set paid_through = app.billing_today(organization_id) - $2::int where organization_id = $1", [org, n]);
        await q("update app.billing_requests set period_start = app.billing_today(organization_id) - $2::int, period_end = app.billing_today(organization_id) - $2::int + 30, from_period_end = app.billing_today(organization_id) - $2::int where organization_id = $1 and purpose = 'renewal'", [org, n]);
      });
    // owner (877) ב: past the grace it is never billed again, but keeps counting up to 30 days; the owners are told once
    await daysAfter(10);
    expect(await limit(org)).toBe(11);
    expect(await asAdmin(async (q) => (await one<{ n: number }>(q, "select app.storage_addon_renewal_gb($1, app.billing_today($1)) as n", [org])).n)).toBe(0);
    await asAdmin((q) => q("select app.run_storage_addon_stop_notices()"));
    const last = await asAdmin(async (q) => (await one<{ d: string }>(q, "select to_char(paid_through + 29, 'DD/MM/YYYY') as d from app.storage_addons where organization_id = $1", [org])).d);
    expect(await asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and title = 'תוספת האחסון הופסקה' and body like $2 and entity_type = 'subscription'", [org, `%תקלה אצלנו%ממשיכה להיחשב עד ${last}%הוסיפו אותה שוב במסך החבילה אחרי שהמנוי יחודש%`]))).toBe(1);
    await daysAfter(29);
    expect(await limit(org)).toBe(11);
    // never from 30 days on, and no second notice (time moves the paid-through day here, so the told day moves with it)
    await daysAfter(30);
    expect(await limit(org)).toBe(1);
    await asAdmin((q) => q("update app.storage_addons set stop_told_for = paid_through where organization_id = $1", [org]));
    await asAdmin((q) => q("select app.run_storage_addon_stop_notices()"));
    expect(await asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and title = 'תוספת האחסון הופסקה'", [org]))).toBe(1);
    await daysAfter(31);
    expect(await limit(org)).toBe(1);
    expect((await addons(owner, org)).lapsed_gb).toBe(10);
    const bq = await asUser(owner.id, async (q) => (await one<{ r: Answer }>(q, "select public.billing_quote($1, $2, 'monthly', 3) as r", [org, plan.key])).r);
    expect(bq).toMatchObject({ action: "purchase", storage_addon_net: 0, storage_addon_dropped_gb: 10 });
    const sum = await asUser(owner.id, async (q) => (await one<{ r: Answer }>(q, "select public.billing_summary($1) as r", [org])).r);
    expect(sum.storage_addon_lapsed_gb).toBe(10);
    // a customer's failure ends it at once past the grace, even with tries left
    await daysAfter(5);
    expect(await limit(org)).toBe(11);
    await asAdmin((q) =>
      q(
        `insert into app.billing_requests (organization_id, kind, purpose, attempt, status, plan_key, billing_cycle, seats, period_start, period_end,
           from_plan_key, from_seats, from_period_end, net_agorot, vat_rate_bp, vat_agorot, total_agorot, provider, error_code, finished_at,
           storage_addon_gb, storage_addon_agorot, storage_addon_monthly_agorot)
         select organization_id, kind, purpose, 2, 'failed', plan_key, billing_cycle, seats, period_start, period_end, from_plan_key, from_seats,
           from_period_end, net_agorot, vat_rate_bp, vat_agorot, total_agorot, provider, 'card_declined', now(), storage_addon_gb, storage_addon_agorot,
           storage_addon_monthly_agorot from app.billing_requests where id = $1`,
        [r.id],
      ),
    );
    expect(await limit(org)).toBe(1);
  });

  it("owner (877) ב: an add-on charge closed as charged after the grace is not billed again by the next renewal, which clears it", async () => {
    await setPrice(10, 1900);
    const { owner, org } = await paidOrg("storage-u");
    await withMethod(org);
    const q1 = await quote(owner, org, 10);
    const req = (await choose(owner, org, 10, q1.total_agorot as number)).request_id as string;
    // the provider's answer is unclear: unrecorded until staff close it, which happens 10 days after the period ended
    await asAdmin(async (q) => {
      await q("update app.billing_requests set status = 'unrecorded', finished_at = now() where id = $1", [req]);
      await q("update public.subscriptions set current_period_end = app.billing_day_start(organization_id, app.billing_today(organization_id) - 10), current_period_start = app.billing_day_start(organization_id, app.billing_today(organization_id) - 40) where organization_id = $1", [org]);
      await q("update app.billing_requests set period_start = app.billing_today(organization_id) - 20, period_end = app.billing_today(organization_id) - 10, from_period_end = app.billing_today(organization_id) - 10 where id = $1", [req]);
      await q("update app.billing_requests set status = 'paid', closed_at = now() where id = $1", [req]);
      await q("select app.billing_apply_paid(r) from app.billing_requests r where r.id = $1", [req]);
    });
    // paid through a past day: our side held it back, so it counts under the 30-day grace; but the next renewal does not
    // bill it and its payment clears it
    expect(await limit(org)).toBe(11);
    await asAdmin((q) => q("select app.queue_billing_renewals()"));
    const r = await renewalOf(org);
    expect(r).toMatchObject({ gb: null, addon: null });
    await pay(r.id);
    expect(await limit(org)).toBe(1);
    expect(await asAdmin(async (q) => (await one<{ gb: number | null }>(q, "select gb from app.storage_addons where organization_id = $1", [org])).gb)).toBeNull();
    expect(await asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and body like '%התוספת הסתיימה%'", [org]))).toBe(1);
  });

  it("review of 5b5949c9: a smaller size must be on sale; the Mexuz-side notice names an off-sale size", async () => {
    await setPrice(10, 1900);
    await setPrice(50, 5900);
    const { owner, org } = await paidOrg("storage-s");
    await withMethod(org);
    const q1 = await quote(owner, org, 50);
    await pay((await choose(owner, org, 50, q1.total_agorot as number)).request_id as string);
    await setPrice(10, null);
    expect(await quote(owner, org, 10)).toMatchObject({ refused: "billing:storage_addon_off_sale" });
    expect(await hint(choose(owner, org, 10, null))).toBe("billing:storage_addon_off_sale");
    expect(await hint(choose(owner, org, 7, null))).toBe("billing:storage_addon");
    // removing the add-on is still allowed
    expect((await choose(owner, org, null, null)).status).toBe("scheduled");
    expect((await choose(owner, org, 50, null)).status).toBe("unscheduled");
    await setPrice(10, 1900);
    // the held size goes off sale and a renewal fails on our side: the notice says to pick another size
    await periodEndsToday(org);
    await asAdmin((q) => q("update app.storage_addons set paid_through = app.billing_today(organization_id) where organization_id = $1", [org]));
    await asAdmin((q) => q("select app.queue_billing_renewals()"));
    const r = await renewalOf(org);
    const job = await claimCharge(r.id);
    await claim(job);
    await record(job, { mode: "charge", ok: false, code: "token_unreadable", final: true });
    await asAdmin(async (q) => {
      await q("update app.storage_addons set paid_through = app.billing_today(organization_id) - 5 where organization_id = $1", [org]);
      await q("update app.billing_requests set period_start = app.billing_today(organization_id) - 5, period_end = app.billing_today(organization_id) + 25, from_period_end = app.billing_today(organization_id) - 5 where id = $1", [r.id]);
    });
    await setPrice(50, null);
    await asAdmin((q) => q("select app.run_storage_addon_stop_notices()"));
    expect(await asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and body like '%הגודל הזה ירד מהמכירה; אפשר לבחור תוספת אחרת%'", [org]))).toBe(1);
    await setPrice(50, 5900);
  });

  it("review of be4ae4af: a time zone change still finds the renewal of the period paid through (a day either side)", async () => {
    await setPrice(10, 1900);
    const { owner, org } = await paidOrg("storage-z");
    await withMethod(org);
    const q1 = await quote(owner, org, 10);
    await pay((await choose(owner, org, 10, q1.total_agorot as number)).request_id as string);
    await periodEndsToday(org);
    await asAdmin((q) => q("update app.storage_addons set paid_through = app.billing_today(organization_id) where organization_id = $1", [org]));
    // the business moves to a zone a day behind for the same moment
    await asAdmin((q) => q("update public.organizations set timezone = 'Pacific/Honolulu' where id = $1", [org]));
    await asAdmin((q) => q("select app.queue_billing_renewals()"));
    const r = await renewalOf(org);
    const gap = await asAdmin(async (q) => (await one<{ d: number }>(q, "select (a.paid_through - r.period_start) as d from app.storage_addons a, app.billing_requests r where a.organization_id = $1 and r.id = $2", [org, r.id])).d);
    expect(gap).toBe(1);
    const job = await claimCharge(r.id);
    await claim(job);
    expect((await record(job, { mode: "charge", ok: false, code: "card_declined", final: true })).status).toBe("failed");
    // 5 days on, keeping the offset: the customer's failure is found, so it neither counts nor is billed
    await asAdmin(async (q) => {
      await q("update app.storage_addons set paid_through = app.billing_today(organization_id) - 5 where organization_id = $1", [org]);
      await q("update app.billing_requests set period_start = app.billing_today(organization_id) - 5 - $2::int, period_end = app.billing_today(organization_id) + 25 - $2::int, from_period_end = app.billing_today(organization_id) - 5 - $2::int where id = $1", [r.id, gap]);
    });
    expect(await limit(org)).toBe(1);
    expect(await asAdmin(async (q) => (await one<{ n: number }>(q, "select app.storage_addon_renewal_gb($1, app.billing_today($1)) as n", [org])).n)).toBe(0);
  });

  it("owner (877) ב: the stop notice says what happened: Mexuz's fault, a scheduled cancel, a business not running, a purchase", async () => {
    await setPrice(10, 1900);
    const { owner, org } = await paidOrg("storage-b");
    await withMethod(org);
    const q1 = await quote(owner, org, 10);
    await pay((await choose(owner, org, 10, q1.total_agorot as number)).request_id as string);
    await periodEndsToday(org);
    await asAdmin((q) => q("update app.storage_addons set paid_through = app.billing_today(organization_id) where organization_id = $1", [org]));
    await asAdmin((q) => q("select app.queue_billing_renewals()"));
    const r = await renewalOf(org);
    const job = await claimCharge(r.id);
    await claim(job);
    expect((await record(job, { mode: "charge", ok: false, code: "token_unreadable", final: true })).status).toBe("failed");
    await asAdmin(async (q) => {
      await q("update app.storage_addons set paid_through = app.billing_today(organization_id) - 5 where organization_id = $1", [org]);
      await q("update app.billing_requests set period_start = app.billing_today(organization_id) - 5, period_end = app.billing_today(organization_id) + 25, from_period_end = app.billing_today(organization_id) - 5 where id = $1", [r.id]);
    });
    const kind = async () => (await asAdmin(async (q) => (await one<{ k: string }>(q, "select app.storage_addon_stop_kind($1) as k", [org])).k));
    const told = (like: string) => asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and body like $2", [org, like]));
    const sweep = () => asAdmin((q) => q("select app.run_storage_addon_stop_notices()"));
    expect(await limit(org)).toBe(11);
    expect(await kind()).toBe("mexuz");
    await sweep();
    await sweep();
    expect(await told("%תקלה אצלנו%")).toBe(1);
    // the told kind is a closed list (named check storage_addons_stop_told_kind)
    expect((await pgError(asAdmin((q) => q("update app.storage_addons set stop_told_kind = 'other' where organization_id = $1", [org])))).message).toContain("storage_addons_stop_told_kind");
    // a scheduled cancel: ended, without any promise to bill it again
    await asAdmin((q) => q("update public.subscriptions set cancel_at_period_end = true where organization_id = $1", [org]));
    expect(await kind()).toBe("ended");
    await sweep();
    expect(await told("%המנוי מתוכנן להתבטל%")).toBe(1);
    expect(await told("%תחויב%")).toBe(0);
    await asAdmin((q) => q("update public.subscriptions set cancel_at_period_end = false where organization_id = $1", [org]));
    // read-only and waiting for deletion are not running either
    await asAdmin((q) => q("update public.organizations set status = 'read_only' where id = $1", [org]));
    expect(await kind()).toBe("ended");
    await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
    await asAdmin((q) =>
      q("insert into app.org_deletions (organization_id, requested_by, confirmed_at, scheduled_for) values ($1, $2, now(), now() + interval '30 days')", [org, owner.id]),
    );
    expect(await kind()).toBe("ended");
    await asAdmin((q) => q("update app.org_deletions set cancelled_at = now() where organization_id = $1", [org]));
    expect(await kind()).toBe("mexuz");
    // a purchase after the Mexuz-side notice says it ended
    await asAdmin(async (q) => {
      const row = await one<{ id: string }>(
        q,
        `insert into app.billing_requests (organization_id, kind, purpose, status, plan_key, billing_cycle, seats, period_start, period_end, net_agorot, vat_rate_bp, vat_agorot, total_agorot, provider, finished_at)
         values ($1, 'charge', 'purchase', 'paid', $2, 'monthly', 3, app.billing_today($1), app.billing_today($1) + 30, 100, 1800, 18, 118, 'fake', now()) returning id`,
        [org, plan.key],
      );
      await q("select app.billing_apply_paid(r) from app.billing_requests r where r.id = $1", [row.id]);
    });
    expect(await told("%התוספת הסתיימה. אפשר לבחור אותה שוב%")).toBe(1);
    expect(await limit(org)).toBe(1);
  });

  it("owner (872) א: a size taken off sale cannot be chosen again once removed or lapsed", async () => {
    await setPrice(10, 1900);
    const { owner, org } = await paidOrg("storage-x1");
    await withMethod(org);
    const q1 = await quote(owner, org, 10);
    await pay((await choose(owner, org, 10, q1.total_agorot as number)).request_id as string);
    const { owner: o2, org: org2 } = await paidOrg("storage-x2");
    await withMethod(org2);
    const q2 = await quote(o2, org2, 10);
    await pay((await choose(o2, org2, 10, q2.total_agorot as number)).request_id as string);
    await setPrice(10, null);
    // the holders keep it
    expect(await limit(org)).toBe(11);
    // removed (scheduled, then the renewal without it is paid)
    expect((await choose(owner, org, null, null)).status).toBe("scheduled");
    await periodEndsToday(org);
    await asAdmin((q) => q("update app.storage_addons set paid_through = app.billing_today(organization_id) where organization_id = $1", [org]));
    await asAdmin((q) => q("select app.queue_billing_renewals()"));
    await pay((await renewalOf(org)).id);
    expect(await limit(org)).toBe(1);
    expect(await quote(owner, org, 10)).toMatchObject({ refused: "billing:storage_addon_off_sale" });
    expect(await hint(choose(owner, org, 10, 100))).toBe("billing:storage_addon_off_sale");
    // lapsed (paid through long ago, the subscription's period still running)
    await asAdmin((q) => q("update app.storage_addons set paid_through = app.billing_today(organization_id) - 40 where organization_id = $1", [org2]));
    expect(await limit(org2)).toBe(1);
    expect(await hint(choose(o2, org2, 10, 100))).toBe("billing:storage_addon_off_sale");
    await setPrice(10, 1900);
  });

  it("review of 706a4cc3: a purchase inside the grace still tells the owners the add-on ended", async () => {
    await setPrice(10, 1900);
    const { owner, org } = await paidOrg("storage-pg");
    await withMethod(org);
    const q1 = await quote(owner, org, 10);
    await pay((await choose(owner, org, 10, q1.total_agorot as number)).request_id as string);
    expect(await limit(org)).toBe(11);
    await asAdmin(async (q) => {
      const row = await one<{ id: string }>(
        q,
        `insert into app.billing_requests (organization_id, kind, purpose, status, plan_key, billing_cycle, seats, period_start, period_end, net_agorot, vat_rate_bp, vat_agorot, total_agorot, provider, finished_at)
         values ($1, 'charge', 'purchase', 'paid', $2, 'monthly', 3, app.billing_today($1), app.billing_today($1) + 30, 100, 1800, 18, 118, 'fake', now()) returning id`,
        [org, plan.key],
      );
      await q("select app.billing_apply_paid(r) from app.billing_requests r where r.id = $1", [row.id]);
    });
    expect(await limit(org)).toBe(1);
    expect(await asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and title = 'תוספת האחסון לא נחשבת כרגע' and body like '%התוספת הסתיימה%'", [org]))).toBe(1);
  });

  it("review of f720ff13: an outage then recovery keeps a paid add-on, but only through 30 days", async () => {
    await setPrice(10, 1900);
    const { owner, org } = await paidOrg("storage-o");
    await withMethod(org);
    const q1 = await quote(owner, org, 10);
    await pay((await choose(owner, org, 10, q1.total_agorot as number)).request_id as string);
    await periodEndsToday(org);
    await asAdmin((q) => q("update app.storage_addons set paid_through = app.billing_today(organization_id) where organization_id = $1", [org]));
    await asAdmin((q) => q("select app.queue_billing_renewals()"));
    const r = await renewalOf(org);
    expect(r.gb).toBe(10);
    // the renewal stays open (an outage) 20 days on: it counts while open
    await asAdmin(async (q) => {
      await q("update app.storage_addons set paid_through = app.billing_today(organization_id) - 20 where organization_id = $1", [org]);
      await q("update app.billing_requests set period_start = app.billing_today(organization_id) - 20, period_end = app.billing_today(organization_id) + 10, from_period_end = app.billing_today(organization_id) - 20 where id = $1", [r.id]);
      await q("update public.subscriptions set current_period_end = app.billing_day_start(organization_id, app.billing_today(organization_id) - 20), current_period_start = app.billing_day_start(organization_id, app.billing_today(organization_id) - 50) where organization_id = $1", [org]);
    });
    expect(await limit(org)).toBe(11);
    // the provider recovers and the renewal is paid: paid through the new period's end
    await pay(r.id);
    expect(await limit(org)).toBe(11);
    expect(await asAdmin(async (q) => (await one<{ ok: boolean }>(q, "select a.paid_through = r.period_end as ok from app.storage_addons a join app.billing_requests r on r.id = $2 where a.organization_id = $1", [org, r.id])).ok)).toBe(true);
    // the same open renewal past 30 days would not count
    await asAdmin((q) => q("update app.storage_addons set paid_through = app.billing_today(organization_id) - 31 where organization_id = $1", [org]));
    expect(await limit(org)).toBe(1);
  });
  it("delta review 5: a cancelled rise is told to every business told of it", async () => {
    await asAdmin((q) => q("delete from app.storage_addon_price_history where gb = 10"));
    await setPrice(10, 1900);
    const { owner, org } = await paidOrg("storage-c1");
    await withMethod(org);
    const q1 = await quote(owner, org, 10);
    const req = (await choose(owner, org, 10, q1.total_agorot as number)).request_id as string;
    await setPrice(10, 2500);
    expect(await asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and title = 'מחיר תוספת האחסון משתנה'", [org]))).toBe(1);
    // its charge fails: no longer a holder, but it was told of the rise
    const job = await claimCharge(req);
    await claim(job);
    await record(job, { mode: "charge", ok: false, code: "card_declined", final: true });
    expect(await limit(org)).toBe(1);
    await setPrice(10, 1900);
    expect(await asAdmin((q) => count(q, "select 1 from public.notifications where organization_id = $1 and title = 'העלאת המחיר של תוספת האחסון בוטלה'", [org]))).toBe(1);
  });

  it("a held add-on is not billed or shown on a renewal while the plan has no storage cap", async () => {
    await setPrice(10, 1900);
    const { owner, org } = await paidOrg("storage-j");
    await withMethod(org);
    const q1 = await quote(owner, org, 10);
    await pay((await choose(owner, org, 10, q1.total_agorot as number)).request_id as string);
    await asAdmin((q) => q("update public.subscriptions set limit_overrides = limit_overrides || '{\"storage_gb\": null}'::jsonb where organization_id = $1", [org]));
    expect(await limit(org)).toBeNull();
    expect(await addons(owner, org)).toMatchObject({ addon: { gb: 10 }, plan_gb: null, limit_gb: null, renewal_addon_net: 0 });
    const summary = await asUser(owner.id, async (q) => (await one<{ r: Answer }>(q, "select public.billing_summary($1) as r", [org])).r);
    expect(summary.storage_addon).toMatchObject({ gb: 10, renewal_net: 0 });
    const bq = await asUser(owner.id, async (q) => (await one<{ r: Answer }>(q, "select public.billing_quote($1, $2, 'monthly', 3) as r", [org, plan.key])).r);
    expect(bq.storage_addon_net).toBe(0);
    await periodEndsToday(org);
    await asAdmin((q) => q("select app.queue_billing_renewals()"));
    const ren = await renewalOf(org);
    expect(ren).toMatchObject({ gb: null, addon: null, net: plan.monthly * ren.seats });
    expect(ren.description).not.toContain("אחסון נוסף");
  });

  it("the checks hold on the requests table and the tables are closed to clients", async () => {
    const { org } = await paidOrg("storage-k");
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
    const e2 = await pgError(
      asAdmin((q) =>
        q(
          `insert into app.billing_requests (organization_id, kind, purpose, status, billing_cycle, period_start, period_end, net_agorot, vat_rate_bp, vat_agorot, total_agorot, storage_addon_gb, storage_addon_agorot, storage_addon_from_gb)
           values ($1, 'charge', 'storage_addon', 'failed', 'monthly', current_date, current_date + 30, 100, 1800, 18, 118, 10, 100, 50)`,
          [org],
        ),
      ),
    );
    expect(e2.code).toBe("23514");
    for (const t of ["storage_addons", "storage_addon_prices", "storage_addon_price_history", "billing_storage_grants"]) {
      expect((await pgError(asUser(staff.id, (q) => q(`select 1 from app.${t}`)))).code).toBe("42501");
    }
  });
});

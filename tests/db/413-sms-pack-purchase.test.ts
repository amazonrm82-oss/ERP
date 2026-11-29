import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMember, asAdmin, asMfaUser, asService, asUser, closePool, count, createOrg, createUser, pgError, type Query } from "./helpers";

afterAll(closePool);

type U = { id: string; email: string };
type Answer = Record<string, unknown>;
type Job = { id: string; lease: string; kind: string; organization_id: string; payload: Answer };

const one = async <T extends object>(q: Query, sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];
const orgStatus = (o: string) => asAdmin(async (q) => (await one<{ s: string }>(q, "select status::text as s from public.organizations where id = $1", [o])).s);

// An active paid business with its owner (and an admin)
async function paidOrg(label: string) {
  const owner = await createUser(`${label}-owner`);
  const org = await createOrg(owner.id, `עסק ${label}`);
  const admin = await addMember(org, owner.id, "admin", `${label}-admin`);
  await asAdmin((q) => q("update public.organizations set status = 'active' where id = $1", [org]));
  return { owner, admin, org };
}

// ---------------------------------------------------------------------------------------------------------------------
// SMS-04 / BIL-13 (owner (510) א): the owner buys an SMS pack through the billing layer (021385)
// ---------------------------------------------------------------------------------------------------------------------
describe("SMS-04: buying an SMS pack (021385)", () => {
  const ciphertext = `ps1.1.${"a".repeat(16)}.${"b".repeat(40)}.${"c".repeat(22)}`;
  let hadFake: string | null = null;
  beforeAll(async () => {
    await asAdmin(async (q) => {
      hadFake = (await q<{ v: string }>("select value as v from app.settings where key = 'billing_fake'")).rows[0]?.v ?? null;
      await q("insert into app.settings (key, value) values ('billing_fake', 'on') on conflict (key) do update set value = excluded.value");
    });
  });
  afterAll(async () => {
    await asAdmin(async (q) => {
      if (hadFake === null) await q("delete from app.settings where key = 'billing_fake'");
      else await q("update app.settings set value = $1 where key = 'billing_fake'", [hadFake]);
    });
  });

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
  const quote = (u: U, org: string, pack: number) =>
    asUser(u.id, async (q) => (await one<{ r: Answer }>(q, "select public.billing_sms_pack_quote($1, $2) as r", [org, pack])).r);
  const begin = (u: U, org: string, pack: number, total: number, key = randomUUID()) =>
    asUser(u.id, async (q) => (await one<{ r: Answer }>(q, "select public.billing_sms_pack_begin($1, $2, $3, $4) as r", [org, key, pack, total])).r);
  const hint = async (p: Promise<unknown>) => {
    const e = await pgError(p);
    return e.hint ?? e.code;
  };
  const balance = (org: string) =>
    asAdmin(async (q) => (await q<{ b: number }>("select balance as b from app.sms_balances where organization_id = $1", [org])).rows[0]?.b ?? null);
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

  it("quotes the pack's price with VAT; owners and admins read it, others learn nothing", async () => {
    const { owner, admin, org } = await paidOrg("smspack-a");
    const member = await addMember(org, owner.id, "member", "smspack-a-member");
    const q1 = await quote(admin, org, 1000);
    expect(q1).toMatchObject({ allowed: true, pack: 1000, net_agorot: 9900 });
    expect((q1.total_agorot as number) - (q1.net_agorot as number)).toBe(q1.vat_agorot);
    expect(await quote(member, org, 1000)).toEqual({ allowed: false });
    expect(await quote(owner, org, 777)).toEqual({ allowed: true, refused: "billing:sms_pack" });
  });

  it("only the owner buys, with a saved method, at the price shown; the paid charge grants the pack once and makes an invoice", async () => {
    const { owner, admin, org } = await paidOrg("smspack-b");
    const q = await quote(owner, org, 300);
    const total = q.total_agorot as number;
    expect(await hint(begin(admin, org, 300, total))).toBe("billing:owner");
    expect(await hint(begin(owner, org, 300, total))).toBe("billing:no_method");
    await withMethod(org);
    expect(await hint(begin(owner, org, 300, total + 1))).toBe("billing:price_changed");
    const key = randomUUID();
    const r = await begin(owner, org, 300, total, key);
    expect(r.status).toBe("pending");
    // a double submit answers the same request
    expect((await begin(owner, org, 300, total, key)).request_id).toBe(r.request_id);
    // a second purchase meets the open charge
    expect(await hint(begin(owner, org, 1000, (await quote(owner, org, 1000)).total_agorot as number))).toBe("billing:busy");

    const job = await claimCharge(r.request_id as string);
    expect(await claim(job)).toMatchObject({ mode: "charge", amount_agorot: total, description: "חבילת SMS של Mexuz, 300 מקטעים" });
    const paid = await record(job, { mode: "charge", ok: true, provider_payment_id: `fake_charge_${randomUUID().slice(0, 8)}` });
    expect(paid.status).toBe("invoice");
    expect(await balance(org)).toBe(300);
    const grant = await asAdmin(async (q2) =>
      one<{ n: number; kind: string; actor: string }>(
        q2,
        "select count(*) over ()::int as n, kind, actor_id::text as actor from app.sms_balance_movements where organization_id = $1",
        [org],
      ),
    );
    expect(grant).toEqual({ n: 1, kind: "purchase", actor: owner.id });
    // applying again (staff's close path, a repeated apply) never grants twice
    await asAdmin((q2) => q2("select app.billing_apply_paid(r) from app.billing_requests r where r.id = $1", [r.request_id]));
    expect(await balance(org)).toBe(300);
    const invoice = await asAdmin(async (q2) =>
      one<{ d: string; t: number }>(q2, "select description as d, total_agorot::int as t from app.billing_invoices where request_id = $1", [r.request_id]),
    );
    expect(invoice).toEqual({ d: "חבילת SMS של Mexuz, 300 מקטעים", t: total });
    expect(await asAdmin((q2) => count(q2, "select 1 from app.platform_log where action = 'sms.purchase' and organization_id = $1", [org]))).toBe(1);
  });

  it("is refused on a business that cannot work, while a cancel is scheduled, and its charge is refused once that is so", async () => {
    const { owner, org } = await paidOrg("smspack-c");
    await withMethod(org);
    const total = (await quote(owner, org, 300)).total_agorot as number;
    await asAdmin((q) => q("update public.subscriptions set cancel_at_period_end = true where organization_id = $1", [org]));
    expect(await hint(begin(owner, org, 300, total))).toBe("billing:cancel_scheduled");
    await asAdmin((q) => q("update public.subscriptions set cancel_at_period_end = false where organization_id = $1", [org]));
    const r = await begin(owner, org, 300, total);
    // the business became read-only (closed by billing) before the worker came: refused before the provider
    await asAdmin(async (q) => {
      await q("select app.billing_close_for_payment($1)", [org]);
    });
    expect(await hint(begin(owner, org, 300, total))).toBe("billing:sms_pack_closed");
    const job = await claimCharge(r.request_id as string);
    expect(await claim(job)).toEqual({ refused: "billing:closed" });
    expect(await balance(org)).toBeNull();
  });

  it("a paid pack never reopens a business closed for payment", async () => {
    const { org } = await paidOrg("smspack-d");
    await asAdmin(async (q) => {
      await q("select app.billing_close_for_payment($1)", [org]);
      const req = await one<{ id: string }>(
        q,
        `insert into app.billing_requests (organization_id, kind, purpose, status, sms_pack, net_agorot, vat_rate_bp, vat_agorot, total_agorot, provider)
         values ($1, 'charge', 'sms_pack', 'paid', 300, 3500, 1800, 630, 4130, 'fake') returning id`,
        [org],
      );
      await q("select app.billing_apply_paid(r) from app.billing_requests r where r.id = $1", [req.id]);
    });
    expect(await orgStatus(org)).toBe("read_only");
    expect(await balance(org)).toBe(300);
  });

  it("review 4: a failed pack charge tells the owners in a pack's own words, never 'the subscription'", async () => {
    const { owner, org } = await paidOrg("smspack-f");
    const titles = await asAdmin(async (q) => {
      for (const [status, code] of [["failed", "card_declined"], ["failed", "secret_key_missing"], ["unrecorded", "retries_spent"]]) {
        const r = await one<{ id: string }>(
          q,
          `insert into app.billing_requests (organization_id, kind, purpose, status, sms_pack, net_agorot, vat_rate_bp, vat_agorot, total_agorot, provider, requested_by)
           values ($1, 'charge', 'sms_pack', 'released', 300, 3500, 1800, 630, 4130, 'fake', $2) returning id`,
          [org, owner.id],
        );
        await q("select app.billing_charge_end(r, $2, $3) from app.billing_requests r where r.id = $1", [r.id, status, code]);
      }
      return (await q<{ t: string; b: string }>("select title as t, body as b from public.notifications where organization_id = $1 order by created_at", [org])).rows;
    });
    // one transaction: every notice has the same created_at, so the order is not fixed
    expect(titles.map((n) => n.t).sort()).toEqual(["החיוב על חבילת ה-SMS לא עבר", "חבילת ה-SMS לא נרכשה", "אנחנו בודקים חיוב של חבילת SMS"].sort());
    for (const n of titles) expect(`${n.t} ${n.b}`).not.toContain("המנוי");
  });

  it("review 5: the platform's billing list filters by the pack purpose", async () => {
    const { owner, org } = await paidOrg("smspack-g");
    const finance = await createUser("smspack-finance");
    await asAdmin(async (q) => {
      await q("insert into app.platform_staff (user_id, role) values ($1, 'finance') on conflict (user_id) do update set role = excluded.role", [finance.id]);
      await q(
        `insert into app.billing_requests (organization_id, kind, purpose, status, sms_pack, net_agorot, vat_rate_bp, vat_agorot, total_agorot, provider, requested_by)
         values ($1, 'charge', 'sms_pack', 'failed', 1000, 9900, 1800, 1782, 11682, 'fake', $2)`,
        [org, owner.id],
      );
    });
    const listed = await asMfaUser(finance.id, async (q) => (await one<{ r: Answer }>(q, "select public.platform_billing_requests(null, 'sms_pack', $1) as r", [org])).r);
    expect((listed.items as Answer[]).map((i) => [i.purpose, i.sms_pack])).toEqual([["sms_pack", 1000]]);
    await asAdmin((q) => q("delete from app.platform_staff where user_id = $1", [finance.id]));
  });

  it("a pack request names no plan or period; a subscription charge names no pack", async () => {
    const { org } = await paidOrg("smspack-e");
    const e = await pgError(
      asAdmin((q) =>
        q(
          `insert into app.billing_requests (organization_id, kind, purpose, status, sms_pack, plan_key, net_agorot, vat_rate_bp, vat_agorot, total_agorot)
           values ($1, 'charge', 'sms_pack', 'pending', 300, (select key from public.plans limit 1), 3500, 1800, 630, 4130)`,
          [org],
        ),
      ),
    );
    expect(e.code).toBe("23514");
    const e2 = await pgError(
      asAdmin((q) =>
        q(
          `insert into app.billing_requests (organization_id, kind, purpose, status, sms_pack, net_agorot, vat_rate_bp, vat_agorot, total_agorot)
           values ($1, 'charge', 'sms_pack', 'pending', 400, 3500, 1800, 630, 4130)`,
          [org],
        ),
      ),
    );
    expect(e2.code).toBe("23514");
  });
});
